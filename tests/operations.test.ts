import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RunLedger } from "../src/state/operations.js";
import { runOnce, retryDeliveries, getOperations, reconcileDelivery } from "../src/runner.js";
import { createMemoryPriceHistoryStore } from "../src/state/price-history.js";
import { MemoryStateStore } from "../src/state/memory.js";
import { formatPrometheusMetrics, getMetricsSnapshot, resetMetricsForTests } from "../src/metrics.js";
import type { BotConfig } from "../src/types.js";

const config: BotConfig = {
  settings: { userAgent: "tests", runIntervalSeconds: 120, requestTimeoutMs: 1000, maxConcurrency: 1, stateTtlDays: 30 },
  sources: [{ type: "html", id: "books", url: "https://example.com/shop", itemSelector: "article",
    fields: { title: { selector: "b" }, price: { selector: "i", transform: "price" } } }],
  rules: [{ source: "books", name: "affordable", all: [{ field: "price", operator: "<=", value: 35 }] }],
  notifiers: []
};
let root: string;
let body: string;
const sample = "<article><b>Notes</b><i>£24.50</i></article>";
const sink = () => ({ name: "test", send: vi.fn(async () => {}) });

beforeEach(() => {
  resetMetricsForTests();
  root = mkdtempSync(join(tmpdir(), "dispatch-test-"));
  vi.stubEnv("OPERATIONS_FILE", join(root, "operations.sqlite"));
  vi.stubEnv("STATE_FILE", join(root, "state.json"));
  vi.stubEnv("STATE_DRIVER", "file");
  vi.stubEnv("PRICE_HISTORY_FILE", join(root, "history.json"));
  body = sample;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

describe("durable dispatch", () => {
  it.each([false, true])("resumes only unacknowledged destinations after a restart (digest=%s)", async (digestMode) => {
    const watch = { ...config, settings: { ...config.settings, digestMode } };
    const first = sink();
    const second = { name: "back-up", send: vi.fn(async () => {}) };
    second.send.mockRejectedValueOnce(new Error("sensitive response")).mockRejectedValueOnce(new Error("fail again"));
    const options = { notifiers: [first, second], workspace: "shop", profile: "retail" };
    const initial = await runOnce(watch, options);
    expect(initial.deliveries?.map((d) => d.status)).toEqual(["accepted", "failed"]);
    expect(JSON.stringify(initial)).not.toContain("sensitive response");
    expect(getOperations("shop", 20, "other").runs).toHaveLength(0);
    expect(getOperations("another").deliveries).toHaveLength(0);
    expect(await retryDeliveries(watch, { ...options, workspace: "another" })).toEqual([]);
    body = ""; // Recovery must not rely on the item still being present.
    await runOnce(watch, options);
    const retry = await retryDeliveries(watch, options);
    expect(retry).toEqual([expect.objectContaining({ status: "accepted", attempts: 3, runId: initial.runId })]);
    expect(first.send).toHaveBeenCalledTimes(1);
    expect(second.send).toHaveBeenCalledTimes(3);
    expect(getMetricsSnapshot().deliveryAttempts).toEqual({ accepted: 2, failed: 2, unknown: 0 });
    expect(formatPrometheusMetrics()).toContain('source_checks_total{status="degraded"} 1');
    const operations = getOperations("shop");
    expect(operations.deliveries.every((d) => d.status === "accepted")).toBe(true);
    expect(operations.attempts.filter((d) => d.destination === "back-up").map((d) => d.status))
      .toEqual(["accepted", "failed", "failed"]);
    body = sample;
    expect((await runOnce(watch, options)).alertCount).toBe(0);
  });

  it("marks ambiguous outcomes for reconciliation without blind retries", async () => {
    const target = sink();
    target.send.mockRejectedValueOnce(new Error("Network timeout"));
    const options = { notifiers: [target] };
    expect((await runOnce(config, options)).deliveries?.[0].status).toBe("unknown");
    expect((await runOnce(config, { ...options, dryRun: true })).alertCount).toBe(0);
    await runOnce(config, options);
    expect(await retryDeliveries(config, options)).toEqual([]);
    expect(target.send).toHaveBeenCalledTimes(1);
  });

  it.each(["accepted", "failed"] as const)("reconciles only unknown outcomes for the selected watch as %s", async (outcome) => {
    const target = sink();
    target.send.mockRejectedValueOnce(new Error("Network timeout"));
    const options = { notifiers: [target], workspace: "books", profile: "retail" };
    const result = await runOnce(config, options);
    const { messageId, destination } = result.deliveries![0];
    expect(() => reconcileDelivery("other", "retail", messageId, destination, outcome)).toThrow(/unavailable/);
    expect(() => reconcileDelivery("books", "other", messageId, destination, outcome)).toThrow(/unavailable/);
    reconcileDelivery("books", "retail", messageId, destination, outcome);
    expect(() => reconcileDelivery("books", "retail", messageId, destination, outcome)).toThrow(/unavailable/);
    const retried = await retryDeliveries(config, options);
    expect(retried).toHaveLength(outcome === "failed" ? 1 : 0);
    expect((await runOnce(config, options)).alertCount).toBe(0);
    expect(target.send).toHaveBeenCalledTimes(outcome === "failed" ? 2 : 1);
  });

  it("recovers stale leases and fences the interrupted worker", async () => {
    const interrupted = new RunLedger({ workspace: "default", profile: "config.yml" });
    try {
      interrupted.acquire("restart");
      const db = new DatabaseSync(join(root, "operations.sqlite"));
      db.exec("UPDATE leases SET expires=0");
      db.close();
      const recovered = await runOnce(config, { requestId: "restart", notifiers: [sink()] });
      expect(recovered.skipped).toBeUndefined();
      expect(() => interrupted.renew()).toThrow(/lease expired/);
      expect(getOperations().runs).toHaveLength(1);
    } finally {
      interrupted.close();
    }
  });

  it("shows missing credentials without falling back to terminal delivery", async () => {
    vi.stubEnv("MISSING_WEBHOOK", "");
    const result = await runOnce({ ...config, notifiers: [{ type: "webhook", webhookUrlEnv: "MISSING_WEBHOOK" }] });
    expect(result.deliveries?.[0]).toMatchObject({ status: "failed", destination: "webhook" });
    expect(result.errors[0]).toMatch(/missing credentials/i);
  });

  it("keeps memory deduplication scoped to the watch for the process lifetime", async () => {
    vi.stubEnv("STATE_DRIVER", "memory");
    const options = { notifiers: [sink()], workspace: "one" };
    await runOnce(config, options);
    expect((await runOnce(config, { ...options, dryRun: true })).alertCount).toBe(0);
    expect((await runOnce(config, options)).alertCount).toBe(0);
    expect((await runOnce(config, { ...options, workspace: "two" })).alertCount).toBe(1);
  });

  it("claims a schedule slot once across competing workers and rejects duplicate requests", async () => {
    const target = sink();
    const options = { requestId: "scheduled/100", notifiers: [target] };
    const summaries = await Promise.all(Array.from({ length: 20 }, () => runOnce(config, options)));
    expect(summaries.filter((run) => !run.skipped)).toHaveLength(1);
    expect(target.send).toHaveBeenCalledTimes(1);
    expect((await runOnce(config, options)).skipped).toBe("duplicate");
    const operations = getOperations();
    expect(operations.runs).toHaveLength(1);
    expect(operations.skips.filter((s) => s.reason === "overlap")).toHaveLength(19);
    expect(operations.skips.filter((s) => s.reason === "duplicate")).toHaveLength(1);
    expect(formatPrometheusMetrics()).toContain('skipped_runs_total{reason="overlap"} 19');
  });
});

describe("observation integrity", () => {
  it("reads all matching Redis keys once and never writes them in a simulation", async () => {
    vi.stubEnv("STATE_DRIVER", "redis");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis.example.org");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
    const commands: string[][] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("redis.example.org")) {
        commands.push(JSON.parse(String(init.body)));
        return Response.json({ result: [new Date().toISOString(), null] });
      }
      return new Response(sample + sample.replace("Notes", "Recipes"));
    }));
    const result = await runOnce(config, { dryRun: true, includeAlerts: true, workspace: "shop" });
    expect(commands).toEqual([["MGET", expect.any(String), expect.any(String)]]);
    expect(result.alerts?.map(alert => alert.title)).toEqual(["Recipes"]);
    expect(getMetricsSnapshot().scrapeRunsTotal).toBe(0);
  });

  it("simulates against historical data while preserving history, dedupe, metrics and delivery state", async () => {
    const target = sink();
    const options = { notifiers: [target] };
    await runOnce(config, options);
    const statePath = join(root, "state.json");
    writeFileSync(statePath, JSON.stringify({ obsolete: "2020-01-01T00:00:00.000Z" }));
    const files = [statePath, join(root, "history.json"), join(root, "operations.sqlite")];
    const snapshot = () => files.map((path) => readFileSync(path));
    const before = snapshot();
    const metrics = getMetricsSnapshot();
    body = "<article><b>Notes</b><i>£12.50</i></article>";
    const simulation = await runOnce({ ...config, rules: [{ source: "books", name: "drop",
      all: [{ field: "price", operator: "decreased" }] }] }, { ...options, dryRun: true });
    expect(simulation.matchedCount).toBe(1);
    expect(simulation.priceHistory?.entries[0].history.map((p) => p.value)).toEqual([24.5, 12.5]);
    expect(snapshot()).toEqual(before);
    expect(getMetricsSnapshot()).toEqual(metrics);
    expect(target.send).toHaveBeenCalledTimes(1);
  });

  it("holds invalid extractions and preserves the last good source timestamp", async () => {
    const watch = { ...config, settings: { ...config.settings, sourceContracts: { books: { requiredFields: ["price"] } } } };
    const options = { notifiers: [sink()] };
    const before = await runOnce(watch, options);
    for (const invalid of ["<article><b>Notes</b></article>", "<div>Redesigned</div>"]) {
      body = invalid;
      const result = await runOnce(watch, options);
      expect(result.sourceHealth?.[0]).toMatchObject({ status: "degraded", lastGoodAt: before.sourceHealth?.[0].lastGoodAt });
      expect(result.priceHistory?.updated).toBe(0);
      expect(result.alertCount).toBe(0);
    }
  });

  it("holds mixed currencies and duplicate IDs but previews only safe values for each source", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      title: "Item " + i + " https://example.org/?token=secret", price: 10, close: 9, stock: 2,
      currency: "gbp", token: "secret", url: "https://example.org/?token=secret"
    }));
    const watch: BotConfig = {
      ...config, settings: { ...config.settings, sourceContracts: { books: { currency: "GBP" } } },
      sources: ["books", "other"].map((id) => ({ id, type: "json", url: "https://example.com/items",
        fields: { title: "title", price: "price", close: "close", stock: "stock", currency: "currency", token: "token", url: "url" } }))
    };
    body = JSON.stringify(rows);
    const options = { dryRun: true };
    const dry = await runOnce(watch, options);
    expect(dry.samples).toHaveLength(20);
    expect(dry.samples?.filter((sample) => sample.sourceId === "books")).toHaveLength(10);
    expect(dry.samples?.[0]).toEqual({
      id: expect.any(String), sourceId: "books", title: "Item 0 [link]", price: 10, close: 9, stock: 2, currency: "GBP"
    });
    expect(JSON.stringify(dry.samples)).not.toContain("secret");
    expect(dry.sourceHealth?.[0].status).toBe("healthy");
    for (const currency of ["EUR", "wrong", ""]) {
      rows[0].currency = currency;
      body = JSON.stringify(rows);
      const result = await runOnce(watch, options);
      expect(result.samples?.[0].currency).toBe(currency === "EUR" ? currency : undefined);
      expect(result.sourceHealth?.[0]).toMatchObject({ status: "degraded", error: expect.stringMatching(/currency/i) });
      expect(result.alertCount).toBe(0);
    }
    body = JSON.stringify([rows[1], rows[1]]);
    const live = await runOnce(watch, { notifiers: [sink()] });
    expect(live.samples).toBeUndefined();
    expect(live.sourceHealth?.[0]).toMatchObject({ status: "degraded", error: expect.stringMatching(/duplicate/i) });
    expect(live.sourceHealth?.[1].status).toBe("healthy");
  });

  it("does not substitute the scrape time for missing or stale timestamps", async () => {
    const watch: BotConfig = {
      ...config, settings: { ...config.settings, sourceContracts: { books: { maxAgeMinutes: 60 } } },
      sources: [{ id: "books", type: "json", url: "https://example.org",
        fields: { title: "title", timestamp: "timestamp" } }]
    };
    for (const timestamp of [undefined, "2000-01-01T12:00:00Z", Date.now()]) {
      body = JSON.stringify([{ title: "Book", timestamp }]);
      const result = await runOnce(watch, { dryRun: true });
      expect(result.sourceHealth?.[0].status).toBe(typeof timestamp === "number" ? "healthy" : "degraded");
    }
  });

  it("keeps quote identity stable and records each dated point only once", async () => {
    const watch: BotConfig = {
      ...config, sources: [{ id: "ticker", type: "stooq", symbol: "abc.us" }],
      rules: [{ name: "rise", source: "ticker", all: [{ field: "price", operator: "increased" }] }]
    };
    const store = createMemoryPriceHistoryStore();
    const notifier = sink();
    const options = { priceHistoryStore: store, stateStore: new MemoryStateStore(), notifiers: [notifier] };
    for (const day of [1, 2, 3, 1, 2, 3]) {
      body = "Symbol,Date,Time,Close\nABC.US,2026-03-0" + day + ",16:00:00," + (day === 3 ? "110" : "100");
      await runOnce(watch, options);
    }
    expect(store.snapshot()).toHaveLength(1);
    expect(store.snapshot()[0].history.map((point) => point.value)).toEqual([100, 100, 110]);
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });
});
