import { describe, expect, it } from "vitest";
import { MAX_BASKET_FEE, planBasket, validateBasketSettings } from "../docs/basket-model.js";

const rules = { currency: "AUD", asOf: "2026-06-15", maxAge: 14, quantity: 1 };
const quote = (sku, supplier, price, role = "offer", extra = {}) => ({
  sku,
  title: sku,
  variant: "standard",
  supplier,
  price,
  role,
  freight: "0",
  currency: "AUD",
  observed: "2026-06-12",
  expires: "2026-06-15",
  stock: "50",
  pack: "1",
  ...extra,
});
const current = (sku, supplier = "Home", price = "10", extra = {}) =>
  quote(sku, supplier, price, "current", extra);
const run = (rows, opts) => planBasket(rows, { ...rules, ...opts });

describe("Basket planning", () => {
  it("spreads a one-time shipping charge across a combination that no single line would justify", () => {
    const rows = Object.freeze(
      [
        current("A", "Home", "10", { freight: "16" }),
        quote("A", "North", "8", "offer", { freight: "20" }),
        current("B", "Home", "10", { freight: "18" }),
        quote("B", "North", "8", "offer", { freight: "" }),
      ].map((row) => Object.freeze(row)),
    );
    const fees = [
      { supplier: "Home", amount: 0 },
      { supplier: "North", amount: 350 },
    ];
    const result = run(rows, { fees });
    expect(result.base).toMatchObject({ goods: 2000, freight: 0, total: 2000 });
    expect(result.plan).toMatchObject({
      goods: 1600,
      freight: 350,
      total: 1950,
      orders: [{ supplier: "North", goods: 1600, freight: 350, total: 1950, count: 2 }],
    });
    expect(result.saving).toBe(50);
    expect(result.items.map((i) => i.status)).toEqual(["switch", "switch"]);
    expect(result.items[1].chosen).toMatchObject({ row: 4, price: 800, freight: null, total: 800 });
    expect(result.items[0].chosen.freight).toBe(2000);
    expect(run(rows.slice(0, 2), { fees }).items[0].status).toBe("keep");
    expect(run(rows).items[1].status).toBe("keep");
  });

  it("applies whole packs to each quantity, skips zero demand, and preserves source numbers", () => {
    const rows = [
      current("A"),
      quote("A", "South", "24", "offer", { pack: "3", freight: "0.99", stock: "5" }),
      current("B"),
      quote("B", "South", "24", "offer", { pack: "3", freight: "0.99", stock: "6" }),
      current("C"),
      quote("C", "West", "1"),
      current("D", "Depot", "9", { freight: "1.11" }),
    ];
    const result = run(rows, {
      quantity: 2,
      quantities: [
        { sku: " A ", quantity: 5 },
        { sku: "B", quantity: 5 },
        { sku: "C", quantity: 0 },
      ],
    });
    expect(result.suppliers).toEqual(["Home", "South", "West", "Depot"]);
    expect(result.items.map((i) => [i.status, i.quantity, i.chosen?.row])).toEqual([
      ["keep", 5, 1],
      ["switch", 5, 4],
      ["excluded", 0, undefined],
      ["keep", 2, 7],
    ]);
    expect(result.items[0].lines.find((l) => l.row === 2).issues.join()).toMatch(/stock/);
    expect(result.items[1].chosen).toMatchObject({ packs: 2, total: 4899 });
    expect(result.items[2].current.total).toBeNull();
    expect(result.base.total).toBe(11911);
    expect(result.plan.total).toBe(11810);
    expect(result.plan.freight).toBe(210);
  });

  it("preserves a negative saving when a supplier cap forces a more expensive solution", () => {
    const rows = [current("A", "North"), quote("A", "South", "20"), current("B", "South")];
    const result = run(rows, { limit: 1 });
    expect(result.frontier).toEqual([
      { limit: 1, total: 3000, suppliers: 1 },
      { limit: 2, total: 2000, suppliers: 2 },
    ]);
    expect(result.saving).toBe(-1000);
    expect(result.plan.orders[0].count).toBe(2);
    expect(run(rows).saving).toBe(0);
  });

  it("reports the first feasible cap without choosing an incomplete plan", () => {
    const result = run(
      [
        current("A", "Home"),
        current("B", "Away"),
        current("C", "Away"),
        quote("B", "Home", "0", "offer", { variant: "other" }),
      ],
      { limit: 1 },
    );
    expect(result.frontier).toEqual([
      { limit: 1, total: null, suppliers: null },
      { limit: 2, total: 3000, suppliers: 2 },
    ]);
    expect(result.plan).toBeNull();
    expect(result.saving).toBeNull();
    expect(result.base.total).toBe(3000);
    expect(result.items.every((i) => i.status === "unplanned" && i.chosen === null)).toBe(true);
  });

  it("keeps ties, then prefers fewer suppliers and stable file order", () => {
    const rows = [current("A", "Old1"), current("B", "Old2"), quote("A", "Old2", "10")];
    const tied = run(rows);
    expect(tied.plan.orders).toHaveLength(2);
    expect(tied.items.every((i) => i.status === "keep")).toBe(true);
    const lower = [...rows, quote("A", "South", "9"), quote("A", "East", "9"), quote("B", "East", "9")];
    expect(run(lower).plan.orders).toEqual([
      { supplier: "East", total: 1800, count: 2, goods: 1800, freight: 0 },
    ]);
    lower.push(quote("B", "South", "9"));
    expect(run(lower).plan.orders[0].supplier).toBe("South");
    expect(run(lower)).toEqual(run(lower));
  });

  it("leaves invalid baselines outside both totals but allows a current-only product", () => {
    const result = run([
      current("A", "Home", "12", { stock: "0" }),
      quote("A", "Shop", "1"),
      current("B"),
      quote("B", "Shop", "1", "offer", { expires: "2026-06-14" }),
      current("C"),
      current("C", "Other"),
      current("D", "Depot", "7", { currency: "gbp" }),
      quote("D", "Foreign", "5", "offer", { currency: "GBP" }),
      quote("E", "Shop", "0"),
      current("F", "Mall", "8", { currency: "CAD" }),
      current(""),
      quote(" ", "Missing", "1"),
    ]);
    expect(result.ignored).toBe(1);
    expect(result.items.map((i) => i.status)).toEqual([
      "held",
      "keep",
      "held",
      "held",
      "held",
      "held",
      "held",
    ]);
    expect(result.base.total).toBe(1000);
    expect(result.plan.total).toBe(1000);
    expect(result.suppliers).not.toContain("Foreign");
    expect(result.items[1].lines[1].issues.join()).toMatch(/expired/);
    expect(result.items[2].issues.join()).toMatch(/Multiple/);
    expect(result.items[3].issues.join()).toMatch(/current/);
  });

  it("distinguishes an empty or excluded basket from a free order", () => {
    for (const result of [
      run([current("A")], { quantities: [{ sku: "A", quantity: 0 }] }),
      run([current("B", "Home", "10", { observed: "2026-01-01" })]),
      run([current("C")], { currency: "EUR" }),
    ]) {
      expect(result).toMatchObject({ base: null, plan: null, saving: null });
      expect(result.frontier.every((point) => point.total === null)).toBe(true);
    }
    expect(run([current("A", "Home", "0")]).plan.total).toBe(0);
  });

  it("keeps distinct fee targets separate and supports literal prototype keys", () => {
    const result = run(
      [current("A", " North "), current("B", "north"), current("__proto__", "constructor")],
      {
        fees: [
          { supplier: "North", amount: 123 },
          { supplier: "constructor", amount: 50 },
        ],
        quantities: [{ sku: "__proto__", quantity: 2 }],
      },
    );
    expect(result.suppliers).toEqual(["North", "north", "constructor"]);
    expect(result.base.total).toBe(4173);
    expect(result.frontier[1].total).toBeNull();
  });

  it("guards overflow for a maximum-sized import with and without fixed fees", () => {
    const rows = Array.from({ length: 2000 }, (_, i) => current(String(i), "North", "45035996273.70"));
    const result = run(rows);
    expect(result.plan.total).toBe(MAX_BASKET_FEE * 2000);
    expect(result.plan.total).toBe(9007199254740000);
    const held = run(rows.slice(0, 1), { fees: [{ supplier: "North", amount: 1 }] });
    expect(held.plan).toBeNull();
    expect(held.items[0].current.issues.join()).toMatch(/safely/);
    expect(() => run(rows.concat(current("extra")))).toThrow(/2,000/);
  });
});

describe("Basket settings", () => {
  it("normalizes fields and validates limits", () => {
    expect(validateBasketSettings({ ...rules, currency: " aud " })).toEqual({
      ...rules,
      limit: 10,
      quantities: [],
      fees: [],
    });
    const rows = [current("A")];
    for (const bad of [
      { currency: "xxx" },
      { asOf: "2025-02-29" },
      { maxAge: 366 },
      { quantity: 0 },
      { quantity: 0.5 },
      { limit: 0 },
      { limit: 11 },
      { limit: 1.3 },
      { limit: "2" },
      { fees: null },
      { quantities: {} },
      { fees: [{ supplier: "Home", amount: -1 }] },
      { fees: [{ supplier: "Home", amount: MAX_BASKET_FEE + 1 }] },
      { fees: [{ supplier: "missing", amount: 0 }] },
      { fees: [{ supplier: "Home", amount: "0" }] },
      {
        fees: [
          { supplier: "Home", amount: 0 },
          { supplier: " Home ", amount: 3 },
        ],
      },
      { quantities: [{ sku: "A", quantity: -1 }] },
      { quantities: [{ sku: "A", quantity: 10001 }] },
      {
        quantities: [
          { sku: "A", quantity: 2 },
          { sku: " A ", quantity: 1 },
        ],
      },
      { quantities: [{ sku: " ", quantity: 0 }] },
      { quantities: [{ sku: "a", quantity: 1 }] },
    ])
      expect(() => run(rows, bad)).toThrow();
    expect(() => run(Array.from({ length: 11 }, (_, i) => current(String(i), "Vendor" + i)))).toThrow(
      /10 suppliers/,
    );
  });
});

// Independent Cartesian enumeration on small catalogues catches local
// choices that fail once a second product shares an existing shipment.
it("matches exhaustive search across every cap for mixed packs, quantities and freight", () => {
  let seed = 157;
  const random = (limit) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % limit;
  };
  for (let n = 0; n < 24; n++) {
    const vendors = ["A", "B", "C", "D"];
    const fees = vendors.filter(() => random(5) < 3).map((supplier) => ({ supplier, amount: random(1400) }));
    const quantities = Array.from({ length: 4 }, (_, i) => ({ sku: String(i), quantity: 1 + random(8) }));
    const options = quantities.map(({ sku }) =>
      vendors.map((vendor, j) =>
        quote(sku, vendor, String(1 + random(12)), j === Number(sku) ? "current" : "offer", {
          pack: String(1 + random(4)),
          freight: String(random(7)),
        }),
      ),
    );
    const minima = [Infinity, Infinity, Infinity, Infinity];
    function enumerate(i, used, total) {
      if (i === options.length) {
        for (let j = used.size - 1; j < minima.length; j++) minima[j] = Math.min(minima[j], total);
        return;
      }
      for (const row of options[i]) {
        const goods = Math.ceil(quantities[i].quantity / Number(row.pack)) * Number(row.price) * 100;
        const fixed = fees.find((f) => f.supplier === row.supplier);
        const delivery = fixed ? (used.has(row.supplier) ? 0 : fixed.amount) : Number(row.freight) * 100;
        enumerate(i + 1, new Set([...used, row.supplier]), total + goods + delivery);
      }
    }
    enumerate(0, new Set(), 0);
    for (const [i, minimum] of minima.entries()) {
      const result = run(options.flat(), { quantities, fees, limit: i + 1 });
      expect(result.frontier.map((point) => point.total)).toEqual(minima);
      expect(result.plan.total).toBe(minimum);
      expect(result.plan.orders.length).toBeLessThanOrEqual(i + 1);
      expect(result.plan.goods + result.plan.freight).toBe(minimum);
      expect(result.plan.orders.reduce((sum, o) => sum + o.total, 0)).toBe(minimum);
    }
  }
});
