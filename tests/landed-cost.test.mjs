import { describe, expect, it } from "vitest";
import { calculateOutcome, parseMoney, formatMoney } from "../docs/landed-cost.js";

const baseline = Object.freeze({
  product: "FIELD-1",
  available: true,
  currency: "GBP",
  pack: 1,
  unit: 3200,
  freight: 0,
});
const offer = Object.freeze({ ...baseline, unit: 2450, freight: 1500 });
const comparison = Object.freeze({ quantity: 10, baseline, offer });

describe("delivered-cost comparison", () => {
  it("separates estimates from invoice evidence and preserves losses", () => {
    expect(calculateOutcome(comparison)).toEqual({
      status: "estimated",
      currency: "GBP",
      baselineTotal: 32000,
      offerTotal: 26000,
      baselinePacks: 10,
      offerPacks: 10,
      estimated: 6000,
      verified: null,
      issues: [],
    });
    expect(calculateOutcome({ ...comparison, invoiceTotal: 26500 })).toMatchObject({
      status: "verified",
      estimated: 6000,
      verified: 5500,
    });
    expect(calculateOutcome({ ...comparison, quantity: 2, invoiceTotal: null })).toMatchObject({
      status: "estimated",
      estimated: 0,
      verified: null,
    });
    expect(calculateOutcome({ ...comparison, quantity: 1, invoiceTotal: 4000 })).toMatchObject({
      status: "verified",
      estimated: -750,
      verified: -800,
    });
    expect(calculateOutcome({ ...comparison, invoiceTotal: 0 })).toMatchObject({
      status: "verified",
      verified: 32000,
    });
  });

  it("removes cancelled purchases from both totals without losing quote evidence", () => {
    expect(calculateOutcome({ ...comparison, invoiceTotal: 26500, cancelled: true })).toMatchObject({
      status: "cancelled",
      estimated: null,
      verified: null,
      baselineTotal: 32000,
      offerTotal: 26000,
    });
  });

  it("buys full packs independently, charges freight once and defaults to singles", () => {
    const order = {
      quantity: 13,
      baseline: { ...baseline, pack: 6, unit: 1200, freight: 100 },
      offer: { ...offer, pack: 4, unit: 750, freight: 200 },
    };
    expect(calculateOutcome(order)).toMatchObject({
      baselinePacks: 3,
      offerPacks: 4,
      baselineTotal: 3700,
      offerTotal: 3200,
      estimated: 500,
    });
    expect(calculateOutcome({ ...order, quantity: 12 })).toMatchObject({ baselinePacks: 2, offerPacks: 3 });
    const single = { ...offer };
    delete single.pack;
    expect(calculateOutcome({ ...comparison, offer: single })).toEqual(calculateOutcome(comparison));
    const high = Number.MAX_SAFE_INTEGER;
    expect(
      calculateOutcome({
        quantity: high,
        baseline: { ...baseline, pack: high - 1 },
        offer: { ...offer, pack: high },
      }),
    ).toMatchObject({ baselinePacks: 2, offerPacks: 1 });
  });

  it("compares matching products only and never guesses a shared currency", () => {
    expect(calculateOutcome({ ...comparison, offer: { ...offer, product: " FIELD-1 " } }).estimated).toBe(
      6000,
    );
    for (const change of [
      { product: "" },
      { product: "FIELD-2" },
      { product: "field-1" },
      { currency: "EUR" },
      { currency: "XXX" },
      { currency: "" },
      { available: false },
      { available: "yes" },
      { pack: null },
      { pack: 0 },
      { pack: 1.1 },
      { unit: -1 },
      { unit: null },
      { unit: "2450" },
      { unit: 0.25 },
      { freight: null },
      { freight: -5 },
      { unit: Number.MAX_SAFE_INTEGER },
      { freight: Number.MAX_SAFE_INTEGER },
    ]) {
      const result = calculateOutcome({ ...comparison, offer: { ...offer, ...change }, invoiceTotal: 26500 });
      expect(result, JSON.stringify(change)).toMatchObject({
        status: "held",
        estimated: null,
        verified: null,
      });
      expect(result.issues.length).toBeGreaterThan(0);
    }
    expect(calculateOutcome({ ...comparison, offer: { ...offer, currency: "EUR" } }).currency).toBe("");
    expect(calculateOutcome({ ...comparison, offer: { ...offer, freight: null } }).offerTotal).toBeNull();
  });

  it("closes an incomplete quote when the buyer cancels it", () => {
    const offer = { ...comparison.offer, freight: null };
    const closed = calculateOutcome({ ...comparison, offer, cancelled: true });
    expect(closed).toMatchObject({ status: "cancelled", estimated: null, verified: null });
    expect(closed.issues.join(" ")).toContain("freight");
  });

  it("holds malformed input and reports each issue once", () => {
    for (const input of [
      null,
      undefined,
      [],
      {},
      { ...comparison, baseline: null },
      ...[0, -1, 1.5, NaN, Infinity, "2", Number.MAX_SAFE_INTEGER + 1].map((quantity) => ({
        ...comparison,
        quantity,
      })),
      ...[-5, 1.1, Infinity, "0"].map((invoiceTotal) => ({ ...comparison, invoiceTotal })),
      { ...comparison, cancelled: "false" },
    ]) {
      const result = calculateOutcome(input);
      expect(result).toMatchObject({ status: "held", estimated: null, verified: null });
      expect(result.issues.length).toBeGreaterThan(0);
      expect(new Set(result.issues).size).toBe(result.issues.length);
    }
  });
});

describe("money input and output", () => {
  it("accepts decimal text without rounding or silently turning missing costs into zero", () => {
    expect(parseMoney(" 24.50 ")).toBe(2450);
    expect(parseMoney("0.1")).toBe(10);
    expect(parseMoney("0")).toBe(0);
    expect(parseMoney("90071992547409.91")).toBe(Number.MAX_SAFE_INTEGER);
    for (const input of [
      "",
      " ",
      null,
      undefined,
      0,
      "-",
      "-0.05",
      "1e3",
      "5,000",
      "£6",
      "1.234",
      "90071992547409.92",
    ]) {
      expect(parseMoney(input)).toBeNull();
    }
  });

  it("formats exact minor units with distinct currency symbols", () => {
    expect(formatMoney(5500, "GBP")).toBe("£55.00");
    expect(formatMoney(-1, "GBP")).toBe("-£0.01");
    expect(formatMoney(0, "EUR")).toBe("€0.00");
    expect(formatMoney(100, "AUD")).not.toEqual(formatMoney(100, "USD"));
    expect(formatMoney(Number.MAX_SAFE_INTEGER, "GBP")).toBe("£90,071,992,547,409.91");
    expect(formatMoney(null, "GBP")).toBe("—");
    expect(formatMoney(100, "XXX")).toBe("—");
  });
});
