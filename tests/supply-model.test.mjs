import { describe, expect, it } from "vitest";
import { calculateOutcome } from "../docs/landed-cost.js";
import { rankSupply, supplySummary } from "../docs/supply-model.js";

const terms = { asOf: "2024-03-01", maxAge: 14, quantity: 10 };
const current = Object.freeze({
  sku: "A001",
  title: "Tent",
  variant: "2P",
  supplier: "North",
  role: "current",
  currency: "AUD",
  price: "32",
  pack: "1",
  stock: "120",
  freight: "0",
  observed: "2024-02-16",
  expires: "2024-03-01",
});
const offer = Object.freeze({ ...current, role: "offer", supplier: "South", price: "24.50", freight: "15" });

function rank(rows, options = {}) {
  return rankSupply(rows, { ...terms, ...options }).groups;
}

describe("supplier ranking", () => {
  it("rounds to whole packs, adds freight once and agrees with purchase outcomes", () => {
    const alternate = { ...offer, price: "106.30", pack: "4", stock: "12", freight: "0.01" };
    const [group] = rank([alternate, current]);
    expect(group.winner).toMatchObject({ row: 1, packs: 3, total: 31891, price: 10630, freight: 1 });
    expect(group).toMatchObject({ status: "switch", saving: 109 });
    const quote = (l) => ({
      product: l.sku,
      currency: l.currency,
      available: true,
      unit: l.price,
      pack: l.pack,
      freight: l.freight,
    });
    const outcome = calculateOutcome({
      quantity: 10,
      baseline: quote(group.current),
      offer: quote(group.winner),
    });
    expect(outcome.estimated).toBe(group.saving);

    const [unavailable] = rank([{ ...alternate, stock: "10" }, current]);
    expect(unavailable).toMatchObject({ winner: null, saving: null, status: "held" });
    expect(unavailable.lines[1].issues).toEqual([expect.stringMatching(/stock/)]);
  });

  it("keeps the current quote for ties and losses and still identifies the best alternative", () => {
    for (const quantity of [1, 2]) {
      const [group] = rank([current, offer], { quantity });
      expect(group).toMatchObject({ winner: { row: 2 }, status: "keep", saving: 0 });
      expect(group.winner.total).toBeGreaterThanOrEqual(group.current.total);
    }
  });

  it("orders only comparable quotes by price, preserving data row numbers through ties", () => {
    const rows = Object.freeze([
      { ...offer, supplier: "East", price: "0", variant: "1P" },
      { ...offer, supplier: "West", price: "1", currency: "GBP" },
      current,
      { ...offer, supplier: "South east" },
      offer,
    ]);
    const [group] = rank(rows);
    expect(group.lines.map((l) => l.row)).toEqual([4, 5, 3, 1, 2]);
    expect(group.winner).toMatchObject({ supplier: "South east", row: 4 });
    expect(group.saving).toBe(6000);
    expect(supplySummary([group])).toMatchObject({ switch: 1, excluded: 2, held: 0 });
    expect(group.lines[3].issues.join()).toMatch(/Variant/);
    expect(group.lines[4].issues.join()).toMatch(/Currency/);
    expect(rank(rows)).toEqual([group]);
  });

  it("trims identifiers while keeping variant and SKU case exact", () => {
    const [a, b] = rank([
      current,
      { ...offer, sku: " A001 ", variant: " 2P ", currency: " aud ", role: " Offer ", supplier: " South " },
      { ...offer, sku: "a001" },
      { ...offer, variant: "2p", supplier: "West" },
    ]);
    expect(a.winner).toMatchObject({
      sku: "A001",
      variant: "2P",
      currency: "AUD",
      role: "offer",
      supplier: "South",
    });
    expect(a.lines.at(-1).issues).toContain("Variant differs from the current quote.");
    expect(b).toMatchObject({ sku: "a001", current: null, winner: null, status: "held", saving: null });
  });

  it("rejects ambiguous current rows, including a duplicate supplier appearing in both roles", () => {
    const [ambiguous] = rank([offer, current, { ...current, supplier: "Another" }]);
    expect(ambiguous).toMatchObject({ current: null, winner: null, status: "held", saving: null });
    expect(ambiguous.lines.every((l) => l.issues.length)).toBe(true);
    const [conflict] = rank([offer, current, { ...offer, supplier: " NORTH " }]);
    expect(conflict.status).toBe("held");
    expect(conflict.current.issues.join()).toMatch(/Duplicate/);
    expect(conflict.winner).toBeNull();
  });

  it("excludes all duplicate alternatives while keeping the remaining eligible offer", () => {
    const [group] = rank([
      offer,
      current,
      { ...offer, supplier: "south " },
      { ...offer, supplier: "West", price: "29" },
    ]);
    expect(group.winner.row).toBe(4);
    expect(group.lines.filter((l) => l.issues.join().includes("Duplicate")).map((l) => l.row)).toEqual([
      1, 3,
    ]);
  });

  it("never joins blank keys and keeps literal keys intact", () => {
    const groups = rank([
      { ...current, sku: " " },
      { ...offer, sku: "" },
      { ...offer, sku: "__proto__" },
      { ...current, sku: "__proto__" },
    ]);
    expect(groups.map((g) => g.status)).toEqual(["held", "held", "switch"]);
    expect(groups[2].sku).toBe("__proto__");
    expect(groups[2].winner.row).toBe(3);
  });

  it("accepts free stock and same-day observation and expiry when the age limit is zero", () => {
    const [group] = rank(
      [
        { ...current, observed: terms.asOf },
        { ...offer, observed: terms.asOf, price: "0.00", freight: "0" },
      ],
      { maxAge: 0 },
    );
    expect(group).toMatchObject({ status: "switch", saving: 32000, winner: { total: 0 } });
  });

  it.each([
    ["observed", "2024-02-15", /older/],
    ["observed", "2024-03-02", /future/],
    ["observed", "2023-02-29", /observation date/],
    ["observed", "2024-02-29T00:00:00Z", /observation date/],
    ["expires", "2024-02-29", /expired/],
    ["expires", "2024-02-30", /expiry date/],
    ["expires", "", /expiry date/],
    ["role", "available", /role/],
    ["variant", " ", /variant/],
    ["supplier", "", /supplier/],
    ["currency", "CAD", /AUD/],
    ["freight", "", /freight/],
    ["price", "1.234", /price/],
    ["price", "1e2", /price/],
    ["price", "-12", /price/],
    ["stock", "0", /stock/],
    ["stock", "-10", /Stock/],
    ["stock", "100.5", /Stock/],
    ["pack", "0", /pack size/],
    ["pack", "1.5", /pack size/],
    ["pack", "9007199254740992", /pack size/],
    ["price", "4503599627.38", /safely/],
  ])("excludes a bad %s value (%s)", (field, value, reason) => {
    const [group] = rank([current, { ...offer, [field]: value }]);
    expect(group).toMatchObject({ status: "held", winner: null, saving: null });
    expect(group.lines[1].issues.join()).toMatch(reason);
  });

  it("excludes every alternative when the baseline is ineligible", () => {
    const groups = rank([{ ...current, stock: "0" }, offer]);
    expect(groups[0]).toMatchObject({ status: "held", saving: null, winner: null });
    expect(supplySummary(groups)).toEqual({ switch: 0, keep: 0, held: 1, excluded: 2, currencies: [] });
  });

  it("sums only compared products and keeps independent currency ledgers", () => {
    const groups = rank([
      current,
      offer,
      { ...current, sku: "B" },
      { ...offer, sku: "B", price: "99" },
      { ...current, sku: "C", currency: "EUR" },
      { ...offer, sku: "C", currency: "EUR" },
      { ...current, sku: "D" },
    ]);
    expect(supplySummary(groups)).toEqual({
      switch: 2,
      keep: 1,
      held: 1,
      excluded: 0,
      currencies: [
        { currency: "AUD", count: 2, baseline: 64000, planned: 58000, saving: 6000 },
        { currency: "EUR", count: 1, baseline: 32000, planned: 26000, saving: 6000 },
      ],
    });
  });

  it("rejects invalid review settings and empty or oversized inputs", () => {
    for (const settings of [
      { quantity: 0 },
      { quantity: 10001 },
      { quantity: 3.1 },
      { quantity: "10" },
      { maxAge: -1 },
      { maxAge: 366 },
      { maxAge: 1.2 },
      { asOf: "2023-02-29" },
      { asOf: "2024-3-01" },
      { asOf: "0000-01-01" },
    ])
      expect(() => rank([current, offer], settings)).toThrow();
    expect(() => rank([])).toThrow();
    expect(() => rank(Array(2001).fill(offer))).toThrow();
  });

  it("keeps a maximal batch exact down to the last cent", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => [
      { ...current, sku: String(i), price: "45035996273.70" },
      { ...offer, sku: String(i), price: "0.01", freight: "0" },
    ]).flat();
    const [total] = supplySummary(rank(rows, { quantity: 1 })).currencies;
    expect(total).toMatchObject({ baseline: 4503599627370000, planned: 1000, saving: 4503599627369000 });
    expect(Number.isSafeInteger(total.saving)).toBe(true);
  });
});
