import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runOnce, getOperations } from "../src/runner.js";
import { MemoryStateStore } from "../src/state/memory.js";
import { createMemoryPriceHistoryStore } from "../src/state/price-history.js";
import type { BotConfig } from "../src/types.js";

const scope = { workspace: "supply", profile: "retail.yml" };
const watch: BotConfig = {
  settings: {
    userAgent: "tests",
    runIntervalSeconds: 120,
    requestTimeoutMs: 1000,
    maxConcurrency: 2,
    stateTtlDays: 30,
    sourceContracts: {
      north: { maxDropPercent: 25, numericRanges: { price: { min: 1, max: 100 } } },
      south: { maxDropPercent: 25 },
    },
  },
  sources: ["north", "south"].map((id) => ({
    type: "json",
    id,
    url: "https://example.org/" + id,
    fields: { title: "title", price: "price" },
  })),
  rules: ["north", "south"].map((source) => ({
    source,
    name: "cheap",
    all: [{ field: "price", operator: "<", value: 50 }],
  })),
  notifiers: [],
};
const catalogue = (count: number, price = 60) =>
  JSON.stringify(Array.from({ length: count }, (_, i) => ({ title: "Private record " + i, price })));
let folder: string;
let file: string;
let north: string | null;
let south: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "quality-runner-"));
  file = join(folder, "operations.sqlite");
  vi.stubEnv("STATE_DRIVER", "file");
  vi.stubEnv("OPERATIONS_FILE", file);
  vi.stubEnv("STATE_FILE", join(folder, "state.json"));
  vi.stubEnv("PRICE_HISTORY_FILE", join(folder, "price-history.json"));
  north = catalogue(8);
  south = catalogue(2);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = url.endsWith("/south") ? south : north;
      return body === null ? new Response("Access denied", { status: 403 }) : new Response(body);
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(folder, { recursive: true, force: true });
});

describe("source quality gates", () => {
  it("keeps rejected rows out of rules, history and new deliveries while healthy peers proceed", async () => {
    const send = vi.fn(async () => {});
    const priceHistoryStore = createMemoryPriceHistoryStore();
    const options = {
      ...scope,
      stateStore: new MemoryStateStore(),
      priceHistoryStore,
      notifiers: [{ name: "sink", send }],
    };
    const first = await runOnce(watch, options);
    expect(first.alertCount).toBe(0);
    expect(first.sourceHealth![0].quality).toMatchObject({ baselineCount: null, status: "pass" });
    expect(first.sourceHealth![0].quality!.checks).toContainEqual(
      expect.objectContaining({ code: "drop", status: "pending" }),
    );
    const historyBefore = priceHistoryStore.snapshot().filter((p) => p.sourceId === "north");
    north = catalogue(6, 0); // Exactly a 25% drop and a bogus match on every row.
    south = catalogue(2, 20);
    const held = await runOnce(watch, options);
    expect(held.sourceHealth![0]).toMatchObject({
      status: "degraded",
      itemCount: 6,
      lastGoodAt: first.sourceHealth![0].lastGoodAt,
      quality: { status: "hold", baselineCount: 8 },
    });
    const report = held.sourceHealth![0].quality!;
    expect(
      report.checks
        .filter((c) => c.status === "hold")
        .map((c) => c.code)
        .sort(),
    ).toEqual(["drop", "range"]);
    expect(JSON.stringify(report)).not.toContain("Private record");
    expect(held.sourceHealth![1]).toMatchObject({ status: "healthy", quality: { baselineCount: 2 } });
    expect(held).toMatchObject({
      itemCount: 2,
      matchedCount: 2,
      alertCount: 2,
      priceHistory: { updated: 2 },
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(priceHistoryStore.snapshot().filter((p) => p.sourceId === "north")).toEqual(historyBefore);
    north = catalogue(6, 30);
    const preview = await runOnce(watch, { ...options, dryRun: true });
    expect(preview.sourceHealth![0]).toMatchObject({ status: "degraded", quality: { baselineCount: 8 } });
    expect(preview.alertCount).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
    north = catalogue(7, 30);
    const recovered = await runOnce(watch, options);
    expect(recovered.sourceHealth![0]).toMatchObject({ status: "healthy", quality: { baselineCount: 8 } });
    expect(recovered.alertCount).toBe(7);
    expect(send).toHaveBeenCalledTimes(9);
    expect((await runOnce(watch, { ...options, dryRun: true })).sourceHealth![0].quality!.baselineCount).toBe(
      7,
    );
  });

  it("keeps simulations read only on a clean installation, a previous database and a current ledger", async () => {
    const preview = () => runOnce(watch, { ...scope, dryRun: true });
    expect((await preview()).sourceHealth![0].quality!.baselineCount).toBeNull();
    expect(existsSync(file)).toBe(false);
    const initial = await runOnce(watch, scope);
    const older = new DatabaseSync(file);
    try {
      older.exec("DROP TABLE quality_baselines");
    } finally {
      older.close();
    }
    const legacy = readFileSync(file);
    north = catalogue(1);
    expect((await preview()).sourceHealth![0].quality!.baselineCount).toBeNull();
    expect(readFileSync(file)).toEqual(legacy);
    north = catalogue(12);
    const upgraded = await runOnce(watch, scope);
    expect(upgraded.sourceHealth![0].quality!.baselineCount).toBeNull();
    const current = readFileSync(file);
    north = catalogue(20);
    expect((await preview()).sourceHealth![0].quality!.baselineCount).toBe(12);
    north = catalogue(9);
    expect((await preview()).sourceHealth![0]).toMatchObject({
      status: "degraded",
      lastGoodAt: upgraded.sourceHealth![0].lastGoodAt,
      quality: { baselineCount: 12 },
    });
    expect(readFileSync(file)).toEqual(current);
    const ops = getOperations(scope.workspace, 20, scope.profile);
    expect(ops.runs.map((r) => r.runId)).toEqual(expect.arrayContaining([initial.runId, upgraded.runId]));
    expect(ops.runs).toHaveLength(2);
  });

  it("isolates baselines by workspace, profile and source across database reopenings and failed runs", async () => {
    const initial = await runOnce(watch, scope);
    north = null;
    const failed = await runOnce(watch, scope);
    expect(failed.sourceHealth![0]).toMatchObject({
      status: "failed",
      lastGoodAt: initial.sourceHealth![0].lastGoodAt,
    });
    expect(failed.sourceHealth![0].quality).toBeUndefined();
    north = catalogue(1);
    for (const alternative of [
      { ...scope, workspace: "other" },
      { ...scope, profile: "pilot.yml" },
    ]) {
      const isolated = await runOnce(watch, alternative);
      expect(isolated.sourceHealth![0]).toMatchObject({
        status: "healthy",
        quality: { baselineCount: null },
      });
    }
    north = catalogue(6);
    const held = await runOnce(watch, scope);
    expect(held.sourceHealth![0]).toMatchObject({ status: "degraded", quality: { baselineCount: 8 } });
    const persisted = getOperations(scope.workspace, 20, scope.profile).runs.find(
      (run) => run.runId === held.runId,
    );
    expect(persisted!.sourceHealth![0].quality).toEqual(held.sourceHealth![0].quality);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      expect(
        db
          .prepare(
            "SELECT accepted_count FROM quality_baselines WHERE source='north' ORDER BY accepted_count",
          )
          .all()
          .map((row) => row.accepted_count),
      ).toEqual([1, 1, 8]);
    } finally {
      db.close();
    }
  });

  it("rolls back both source baselines when the final run summary cannot be committed", async () => {
    const initial = await runOnce(watch, scope);
    const db = new DatabaseSync(file);
    try {
      db.exec(`CREATE TRIGGER simulate_failure BEFORE UPDATE OF summary ON runs
        BEGIN SELECT RAISE(ABORT, 'summary unavailable'); END;`);
    } finally {
      db.close();
    }
    north = catalogue(12);
    south = catalogue(10);
    await expect(runOnce(watch, scope)).rejects.toThrow(/summary unavailable/);
    north = catalogue(6);
    south = catalogue(1);
    const preview = await runOnce(watch, { ...scope, dryRun: true });
    expect(preview.sourceHealth!.map((h) => h.quality!.baselineCount)).toEqual([8, 2]);
    expect(preview.sourceHealth!.map((h) => h.lastGoodAt)).toEqual(
      initial.sourceHealth!.map((h) => h.lastGoodAt),
    );
    expect(getOperations(scope.workspace, 20, scope.profile).runs).toHaveLength(1);
  });

  it("keeps stale quote rejection visible even if all configured checks pass", async () => {
    const ticker: BotConfig = {
      ...watch,
      sources: [{ id: "ticker", type: "stooq", symbol: "abc.us" }],
      rules: [],
    };
    const options = {
      stateStore: new MemoryStateStore(),
      priceHistoryStore: createMemoryPriceHistoryStore(),
    };
    north = "Symbol,Date,Time,Close\nABC.US,2026-03-02,16:00:00,100";
    await runOnce(ticker, options);
    north = "Symbol,Date,Time,Close\nABC.US,2026-03-01,16:00:00,99";
    const rejected = await runOnce(ticker, options);
    expect(rejected.sourceHealth![0]).toMatchObject({ status: "degraded", quality: { status: "hold" } });
    expect(rejected.sourceHealth![0].quality!.checks[0]).toMatchObject({ code: "freshness", status: "hold" });
    expect(rejected.priceHistory!.updated).toBe(0);
  });
});
