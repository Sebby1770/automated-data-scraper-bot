/* global Response, fetch */
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, afterEach } from "vitest";
import { createApi } from "../src/http-api.ts";
import { loadConfig } from "../src/config.ts";
import { ReviewStore, disposition } from "../src/review-store.ts";
import { suggestRepair } from "../src/repair.ts";
import { cataloguePath, readCatalogue, replay } from "../src/replay.ts";
import { parseCatalogue, evaluateCatalogue } from "../docs/replay-model.js";
import { createConfig, defaultDraft, toYaml } from "../docs/watch-model.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("workspace decisions", () => {
  it("keeps browser and runtime results identical down to each event", () => {
    const input = readCatalogue();
    const browser = parseCatalogue(readFileSync(cataloguePath, "utf8"));
    for (const value of [0, 20, 24.49, 24.5, 25, 35, 90]) {
      const expected = evaluateCatalogue(browser, value, 35);
      const actual = replay(input, Math.round(100 * value));
      expect(actual.rows.map((r) => [r.id, r.selected, r.eligible])).toEqual(
        expected.rows.map((r) => [r.event, r.selected, r.eligible]),
      );
      expect(actual.candidate).toMatchObject({
        reviews: expected.reviewCount,
        recall: expected.recall,
        precision: expected.precision,
      });
      expect(replay(input, Math.round(100 * value))).toEqual(actual);
    }
  });
  it("enforces assignments, future snoozes and dismissal reasons", () => {
    const data = { id: "E001", version: 0 };
    for (const status of ["assigned", "dismissed", "snoozed"])
      expect(disposition.safeParse({ ...data, status }).success).toBe(false);
    expect(
      disposition.safeParse({ ...data, status: "snoozed", until: "2025-01-01T00:00:00.000Z" }).success,
    ).toBe(false);
  });
  it("freezes the base configuration and rejects drift and cross-profile approvals", () => {
    const db = new ReviewStore(":memory:"),
      user = { name: "Lead", workspace: "red" };
    try {
      const base = loadConfig("config.example.yml");
      const id = db.draft(user, "books", base, {
        rule: 1,
        clause: "all",
        index: 0,
        value: 25,
        reason: "Test",
      });
      expect(() => db.activate(user, "other", base, id, 0, "Test")).toThrow(/unavailable/);
      db.activate(user, "books", base, id, 0, "Test");
      expect(db.activeConfig("red", "books", base).rules[1].all[0].value).toBe(25);
      expect(base.rules[1].all[0].value).toBe(35);
      base.settings.runIntervalSeconds++;
      expect(() => db.activeConfig("red", "books", base)).toThrow(/changed/);
      db.activate(user, "books", base, 0, id, "Drift");
      expect(db.activeConfig("red", "books", base)).toBe(base);
    } finally {
      db.close();
    }
  });
  it("rejects ambiguous mappings and model suggestions outside the passing list", async () => {
    const samples = [25, 20].map((expected) => ({
      html: '<i class="offer">£' + expected + "</i>",
      expected,
    }));
    const input = { samples, current: ".before", source: "books" };
    expect((await suggestRepair(input)).selector).toBe(".offer");
    await expect(
      suggestRepair({ ...input, samples: samples.map((s) => ({ ...s, html: s.html + s.html })) }),
    ).rejects.toThrow(/No single class/);
    vi.stubEnv("REPAIR_OLLAMA_MODEL", "test");
    const mock = vi.fn(async () => Response.json({ response: JSON.stringify({ selector: ".unsafe" }) }));
    vi.stubGlobal("fetch", mock);
    await expect(suggestRepair({ ...input, useModel: true })).rejects.toThrow(/failed fixture/);
    expect(mock.mock.calls[0][1].body).not.toContain("<i");
  });
  it("isolates samples, detects concurrent edits, and approves a replayed public rule", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("REVIEW_FILE", ":memory:");
    vi.stubEnv("DASHBOARD_SECRET", "");
    vi.stubEnv(
      "DASHBOARD_USERS",
      JSON.stringify(
        ["admin", "viewer", "operator", "other"].map((token) => ({
          token,
          name: token,
          workspace: token === "other" ? "blue" : "red",
          role: token === "other" ? "admin" : token,
          profiles: ["config.example.yml"],
        })),
      ),
    );
    const server = createApi().listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      async function call(path, body, token = "admin", mode = "") {
        const resp = await fetch(
          "http://127.0.0.1:" +
            server.address().port +
            "/api/review" +
            path +
            "?profile=config.example.yml" +
            mode,
          {
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
            method: body ? "POST" : "GET",
            body: JSON.stringify(body),
          },
        );
        return { status: resp.status, ...(await resp.json()) };
      }
      const demo = "&mode=demo";
      expect((await call("/demo", {}, "viewer")).status).toBe(403);
      expect((await call("/demo", {}, "operator")).ok).toBe(true);
      const sample = await call("", undefined, "viewer", demo);
      expect(sample.data.cases).toHaveLength(15);
      expect((await call("", undefined, "other", demo)).data.cases).toHaveLength(0);
      const edit = { id: "E001", version: 0, status: "useful", note: "Same edition" };
      const responses = await Promise.all(["operator", "admin"].map((t) => call("/case", edit, t, demo)));
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await call("/case", edit, "other", demo)).status).toBe(409);
      expect((await call("/retry", {}, "viewer")).status).toBe(403);
      expect((await call("/retry", {}, "operator", demo)).status).toBe(400);
      const live = (await call("")).data;
      expect(live.cases).toHaveLength(0);
      const exported = createConfig("books", defaultDraft("books"));
      exported.rules[0].all[0].value = 20;
      const body = { yaml: toYaml(exported), fingerprint: live.fingerprint, reason: "Stress test" };
      expect((await call("/revisions", body, "operator")).status).toBe(403);
      const draft = await call("/revisions", body);
      expect(draft.status).toBe(200);
      const revision = (await call("")).data.revisions[0];
      expect(revision.comparison.candidate.missedIds).toHaveLength(3);
      expect(revision.comparison.lost).toHaveLength(30);
      const publish = { id: draft.data.id, expected: 0, reason: "Test" };
      expect((await call("/activate", publish, "other")).status).toBe(404);
      expect((await call("/activate", publish)).ok).toBe(true);
      expect((await call("/activate", publish)).status).toBe(409);
      expect((await call("/activate", { id: 0, expected: publish.id, reason: "Rollback" })).ok).toBe(true);
      expect((await call("", undefined, "other", "&export=1")).data.events).toHaveLength(0);
      expect((await call("")).data.events.map((e) => e.action)).toEqual(["activate", "activate", "draft"]);
    } finally {
      server.close();
    }
  });
});
