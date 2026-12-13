import { describe, expect, it } from "vitest";
import { calculateOutcome } from "../docs/landed-cost.js";
import type { PurchaseLine, PurchaseVersion } from "../src/outcomes.js";
import { weeklyReport } from "../src/weekly-report.js";

function version(
  revision: number,
  created: string,
  invoice: number | null,
  cancelled = false,
  currency = "GBP",
): PurchaseVersion {
  const quote = { unit: 3200, pack: 1, freight: 0, available: true, product: "Book", currency };
  const input = {
    baseline: quote,
    offer: { ...quote, unit: 2450, freight: 1500 },
    quantity: 10,
    invoiceTotal: invoice,
    cancelled,
  };
  return {
    source: "ERP",
    order: "PO-1",
    line: "1",
    title: "Field Notes",
    actor: "Buyer",
    caseId: "",
    invoice: invoice == null ? "" : "INV-1",
    revision,
    created,
    input,
    result: calculateOutcome(input),
  };
}
function line(latest: PurchaseVersion, ...history: PurchaseVersion[]): PurchaseLine {
  return { ...latest, history };
}
describe("weekly recognition by save date", () => {
  it("carries values across UTC weeks, including a correction and reversal", () => {
    const pending = version(1, "2026-11-30T08:30:00Z", null);
    const original = version(2, "2026-12-07T00:59:00+01:00", 26500);
    const revised = version(3, "2026-12-07T00:00:00Z", 26700);
    const cancelled = version(4, "2026-12-14T07:30:00Z", 26700, true);
    const order = line(cancelled, revised, original, pending);
    const weeks = weeklyReport([order]);
    expect(weeks.map((w) => [w.start, w.end, w.net, w.movements[0].kind])).toEqual([
      ["2026-12-14", "2026-12-20", -5300n, "Reversal"],
      ["2026-12-07", "2026-12-13", -200n, "Correction"],
      ["2026-11-30", "2026-12-06", 5500n, "Recognised"],
    ]);
    expect(order.history.map((v) => v.revision)).toEqual([3, 2, 1]);
  });
  it("keeps currencies separate and reverses a loss in the same week", () => {
    const at = "2027-01-01T02:00:00Z";
    const loss = version(1, at, 37000);
    const weeks = weeklyReport([
      line(version(2, at, 37000, true), loss),
      line(version(1, at, 31000, false, "AUD")),
    ]);
    expect(weeks.map((w) => [w.start, w.currency, w.net])).toEqual([
      ["2026-12-28", "AUD", 1000n],
      ["2026-12-28", "GBP", 0n],
    ]);
    expect(weeks[1].movements.map((m) => m.delta)).toEqual([5000n, -5000n]);
  });
  it("excludes pending and held amounts and preserves a verified zero", () => {
    const at = "2026-12-14T12:00:00Z";
    const held = version(1, at, 26000);
    held.input.offer.available = false;
    held.result = calculateOutcome(held.input);
    expect(weeklyReport([line(held), line(version(1, at, null))])).toEqual([]);
    expect(weeklyReport([line(version(1, at, 32000))])[0].movements[0]).toMatchObject({
      kind: "Recognised",
      delta: 0n,
    });
  });
});
