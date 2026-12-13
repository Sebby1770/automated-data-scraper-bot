import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../src/http-api.js";
import { ReviewStore } from "../src/review-store.js";

const headers =
  "Source,Order,Line,Revision,CaseID,Title,Product,Quantity,Currency,BaselineUnit,BaselinePack,BaselineFreight,OfferUnit,OfferPack,OfferFreight,Invoice,InvoiceTotal,Cancelled";
const offer = "Bookshop,PO-100,1,1,,Field Notes,BOOK-01,10,GBP,32,1,0,24.50,1,15,,,No";
const invoiced = offer.replace("PO-100,1,1", "PO-100,1,2").replace("15,,,No", "15,INV-01,265.00,No");
const cancelled = invoiced.replace("PO-100,1,2", "PO-100,1,3").replace(",No", ",Yes");
const user = { name: "Reviewer", workspace: "books" };
const profile = "config.example.yml";
const csv = (...rows: string[]) => [headers, ...rows].join("\r\n");
function stage(db: ReviewStore, data: string) {
  const preview = db.importOutcomes(user, profile, { csv: data, commit: false });
  return { csv: data, commit: true, previewHash: preview.previewHash };
}
function save(db: ReviewStore, data: string) {
  return db.importOutcomes(user, profile, stage(db, data));
}
const stores: ReviewStore[] = [];
function create(file = ":memory:") {
  const db = new ReviewStore(file);
  stores.push(db);
  return db;
}
afterEach(() => {
  for (const db of stores.splice(0)) db.close();
  vi.unstubAllEnvs();
});

describe("purchase reconciliation", () => {
  it("projects a review before committing and counts each order line once across revisions", () => {
    const db = create();
    const first = stage(db, csv(offer, offer));
    expect(db.outcomes(user.workspace, profile)).toEqual({ lines: [], totals: [] });
    expect(db.list(user.workspace, profile).events).toHaveLength(0);
    const result = db.importOutcomes(user, profile, first);
    expect(result.changes).toEqual({ inserted: 1, updated: 0, unchanged: 1 });
    expect(result.totals[0]).toMatchObject({ estimated: 6000, verified: 0, estimatedCount: 1 });
    const amended = save(db, csv(invoiced));
    expect(amended.changes).toMatchObject({ updated: 1 });
    expect(amended.totals[0]).toMatchObject({
      estimated: 0,
      verified: 5500,
      estimatedCount: 0,
      verifiedCount: 1,
    });
    expect(amended.lines[0].history[0]).toMatchObject({ revision: 1, result: { estimated: 6000 } });
    // Retrying either the old file or a lost HTTP response cannot undo the latest invoice.
    expect(db.importOutcomes(user, profile, first).changes?.unchanged).toBe(2);
    expect(save(db, csv(invoiced)).changes?.unchanged).toBe(1);
    expect(db.list(user.workspace, profile).events).toHaveLength(2);
    const reversed = save(db, csv(cancelled));
    expect(reversed.totals[0]).toMatchObject({ estimated: 0, verified: 0, cancelledCount: 1 });
    expect(reversed.lines[0].history.map((row) => row.revision)).toEqual([2, 1]);
    expect(reversed.lines[0].history[0].invoice).toBe("INV-01");
    expect(() => stage(db, csv(invoiced.replace("PO-100,1,2", "PO-100,1,4")))).toThrow(/cancelled/);
  });

  it("keeps negative results, exception counts, pack costs and currencies separate", () => {
    const db = create();
    const data = [
      headers + ",OfferProduct,OfferCurrency,BaselineAvailable,OfferAvailable",
      offer + ",BOOK-01,GBP,Yes,Yes",
      offer.replace("PO-100", "PO-101") + ",OTHER,GBP,Yes,Yes",
      offer.replace("PO-100", "PO-102") + ",BOOK-01,USD,Yes,Yes",
      offer.replace("PO-100", "PO-103").replace("15,,,No", "15,INV-02,338.24,No") + ",BOOK-01,GBP,Yes,Yes",
      offer.replace("PO-100", "PO-104").replace("GBP", "AUD").replace("24.50,1", "24.50,3") +
        ",BOOK-01,AUD,Yes,Yes",
      offer.replace("PO-100", "PO-105") + ",BOOK-01,GBP,Yes,No",
    ].join("\n");
    const result = save(db, data);
    expect(result.totals).toMatchObject([
      { currency: "AUD", estimated: 20700, verified: 0 },
      { currency: "GBP", estimated: 6000, verified: -1824, heldCount: 3 },
    ]);
    expect(
      result.lines.filter((row) => row.result.status === "held").every((row) => row.result.issues.length),
    ).toBe(true);
  });

  it("accepts quoted titles and blank optional overrides, then applies a revised invoice without double counting", () => {
    const db = create();
    const file =
      "\uFEFF" +
      headers +
      ",OfferProduct,OfferCurrency\n" +
      offer.replace("Field Notes", '"Field Notes, hardcover"') +
      ",,";
    expect(save(db, file).lines[0]).toMatchObject({
      title: "Field Notes, hardcover",
      result: { estimated: 6000 },
    });
    const revised = invoiced.replace("Field Notes", '"Field Notes, hardcover"');
    save(db, csv(revised));
    const corrected = revised.replace("PO-100,1,2", "PO-100,1,3").replace("265.00", "275");
    const latest = save(db, csv(corrected));
    expect(latest.totals[0]).toMatchObject({ verified: 4500, verifiedCount: 1, estimated: 0 });
    expect(latest.lines[0].history[0].result.verified).toBe(5500);
    expect(() =>
      save(db, csv(corrected.replace("PO-100,1,3", "PO-100,1,4").replace("INV-01,275", ","))),
    ).toThrow(/explicitly/);
  });

  it("holds missing freight, permits filling a blank before invoicing and freezes known costs", () => {
    const db = create();
    const blank = offer.replace("15,,,No", ",,,No");
    const held = save(db, csv(blank));
    expect(held.lines[0].result.status).toBe("held");
    expect(held.totals[0].estimated).toBe(0);
    expect(() => save(db, csv(invoiced))).toThrow(/frozen/);
    const completed = save(db, csv(offer.replace("PO-100,1,1", "PO-100,1,2")));
    expect(completed.totals[0].estimated).toBe(6000);
    const changed = invoiced.replace("PO-100,1,2", "PO-100,1,3");
    expect(() => save(db, csv(changed.replace(",32,", ",55,")))).toThrow(/frozen/);
    expect(() => save(db, csv(changed.replace("BOOK-01", "BOOK-02")))).toThrow(/frozen/);
    expect(() => save(db, csv(changed.replace("10,GBP", "20,GBP")))).toThrow(/frozen/);
    expect(save(db, csv(changed)).totals[0].verified).toBe(5500);
  });

  it("shows each staged revision exactly once without unrelated or repeated rows", () => {
    const db = create();
    const unrelated = offer.replace("PO-100", "PO-222");
    save(db, csv(unrelated));
    const data = csv(unrelated, offer, offer, invoiced, cancelled);
    const preview = db.importOutcomes(user, profile, { csv: data, commit: false });
    expect(preview.staged?.map((v) => [v.order, v.revision, v.result.status])).toEqual([
      ["PO-100", 1, "estimated"],
      ["PO-100", 2, "verified"],
      ["PO-100", 3, "cancelled"],
    ]);
    expect(preview.changes).toEqual({ inserted: 1, updated: 2, unchanged: 2 });
    expect(db.outcomes(user.workspace, profile).lines).toHaveLength(1);
    expect(save(db, data).staged).toBeUndefined();
  });

  it("can supply missing freight after an early invoice while preserving the original evidence", () => {
    const db = create();
    const early = invoiced.replace("PO-100,1,2", "PO-100,1,1").replace("15,INV", ",INV");
    expect(save(db, csv(early)).totals[0].heldCount).toBe(1);
    expect(() => save(db, csv(invoiced.replace("265.00", "255.00")))).toThrow(/frozen/);
    const complete = save(db, csv(invoiced));
    expect(complete.totals[0]).toMatchObject({ verified: 5500, heldCount: 0 });
    expect(complete.lines[0].history[0].input.offer.freight).toBeNull();
  });

  it("rejects partial writes, bad evidence and unpreviewed changes", () => {
    const db = create();
    const request = stage(db, csv(offer));
    expect(() => db.importOutcomes(user, profile, { csv: csv(offer), commit: true })).toThrow(/Preview/);
    expect(() =>
      db.importOutcomes(user, profile, { ...request, csv: csv(offer.replace("GBP", "EUR")) }),
    ).toThrow(/Preview/);
    for (const data of [
      csv(offer, offer.replace("GBP", "EUR")),
      csv(offer, invoiced.replace("PO-100,1,2", "PO-100,1,4")),
      csv(offer, invoiced.replace("INV-01", "")),
      csv(offer.replace("24.50", "24.555")),
      csv(offer.replace(",10,", ",0,")),
      csv(offer.replace(",No", ",Maybe")),
      csv(offer.replace(",10,", ",1e2,")),
      csv(offer.replace("BOOK-01", '"unterminated')),
      csv(offer).replace("Order,Line", "Line,Line"),
      csv(offer).replace("BaselineUnit", "Unexpected"),
      csv(...Array<string>(501).fill(offer)),
      "a".repeat(96 * 1024 + 1),
    ]) {
      expect(() => db.importOutcomes(user, profile, { ...request, csv: data })).toThrow();
    }
    expect(db.list(user.workspace, profile).events).toHaveLength(0);
    expect(db.outcomes(user.workspace, profile).lines).toHaveLength(0);
  });

  it("detects concurrent imports across connections and persists the complete history", () => {
    const folder = mkdtempSync(join(tmpdir(), "purchase-ledger-"));
    const file = join(folder, "review.sqlite");
    try {
      const db = create(file);
      const other = create(file);
      const pending = stage(db, csv(offer));
      save(other, csv(offer.replace("PO-100", "PO-101")));
      expect(() => db.importOutcomes(user, profile, pending)).toThrow(/Preview/);
      expect(db.outcomes(user.workspace, profile).lines).toHaveLength(1);
      save(db, csv(offer, invoiced));
      const restored = create(file);
      expect(
        restored.outcomes(user.workspace, profile).lines.find((r) => r.order === "PO-100")?.history,
      ).toHaveLength(1);
      expect(restored.outcomes("unrelated", profile).lines).toEqual([]);
      expect(restored.outcomes(user.workspace, "other.yml").lines).toEqual([]);
    } finally {
      for (const db of stores.splice(0)) db.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

it("limits import, linked cases and exported order evidence to the authorised profile and mode", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("REVIEW_FILE", ":memory:");
  vi.stubEnv("DASHBOARD_SECRET", "");
  vi.stubEnv(
    "DASHBOARD_USERS",
    JSON.stringify(
      ["viewer", "operator", "admin", "other"].map((token) => ({
        token,
        name: token,
        role: token === "other" ? "operator" : token,
        workspace: token === "other" ? "elsewhere" : "team",
        profiles: [profile],
      })),
    ),
  );
  const server = createApi().listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/review";
  const query = "?profile=" + profile;
  const demo = query + "&mode=demo";
  const request = (path: string, token: string, body?: object) =>
    fetch(base + path, {
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
    });
  try {
    const sample = { csv: csv(offer.replace(",,Field", ",E001,Field")), commit: false };
    const route = "/outcomes/import";
    expect((await request("/outcomes" + query, "invalid")).status).toBe(401);
    expect((await request("/outcomes?profile=configs/retail-watch.yml", "operator")).status).toBe(403);
    expect((await request(route + demo, "viewer", sample)).status).toBe(403);
    expect((await request(route + demo, "operator", sample)).status).toBe(400);
    expect((await request("/demo" + query, "operator", {})).status).toBe(200);
    expect((await request(route + query, "operator", sample)).status).toBe(400);
    expect((await request(route + demo, "other", sample)).status).toBe(400);
    const preview = await (await request(route + demo, "operator", sample)).json();
    expect(preview.data.lines[0].caseId).toBe("E001");
    expect((await (await request("/outcomes" + demo, "admin")).json()).data.lines).toEqual([]);
    const accept = { ...sample, commit: true, previewHash: preview.data.previewHash };
    expect((await request(route + demo, "operator", accept)).status).toBe(200);
    const exported = await request("/outcomes" + demo + "&export=1", "viewer");
    expect(exported.headers.get("content-disposition")).toContain("purchase-outcomes.json");
    expect((await exported.json()).data.lines[0].actor).toBe("operator");
    expect((await (await request("/outcomes" + query, "viewer")).json()).data.lines).toEqual([]);
    expect((await (await request("/outcomes" + demo, "other")).json()).data.lines).toEqual([]);
    expect(
      (await (await request(demo, "operator")).json()).data.events.map((v: { action: string }) => v.action),
    ).toEqual(["orders-export", "orders-import"]);
  } finally {
    server.close();
  }
});
