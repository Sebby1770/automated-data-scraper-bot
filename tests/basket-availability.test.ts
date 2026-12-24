import { describe, expect, it } from "vitest";
import { basketOrders, basketReport } from "../docs/basket-export.js";
import { readPlan, writePlan } from "../docs/basket-input.js";
import { planBasket, validateBasketSettings } from "../docs/basket-model.js";

const rules = {
  asOf: "2026-06-12",
  currency: "AUD",
  quantity: 1,
  maxAge: 14,
  limit: 3,
  quantities: [],
  fees: [{ supplier: "West", amount: 125 }],
};
function quote(sku: string, supplier: string, price: number, role = "offer") {
  return {
    sku,
    supplier,
    price: String(price),
    role,
    title: sku,
    variant: "Standard",
    currency: "AUD",
    observed: "2026-06-12",
    expires: "2026-06-15",
    stock: "30",
    pack: "1",
    freight: "0",
  };
}
const rows = [
  quote("A", "West", 4, "current"),
  quote("A", "North", 6),
  quote("B", "West", 5, "current"),
  quote("B", "East", 7),
];
const pointTotal = (point: { total: number | null }) => point.total;

describe("Supplier availability", () => {
  it("keeps reference prices, freight and source evidence when the current supplier is out", () => {
    const original = planBasket(rows, rules);
    const settings = { ...rules, unavailable: [" West "] };
    const result = planBasket(rows, settings);
    expect(result.base).toEqual(original.base);
    expect(result.base).toMatchObject({ goods: 900, freight: 125, total: 1025 });
    expect(result.items.map((item) => item.lines)).toEqual(original.items.map((item) => item.lines));
    expect(result).toMatchObject({
      suppliers: ["West", "North", "East"],
      plan: { goods: 1300, freight: 0, total: 1300 },
      saving: -275,
      frontier: [
        { limit: 1, total: null, suppliers: null },
        { limit: 2, total: 1300, suppliers: 2 },
        { limit: 3, total: 1300, suppliers: 2 },
      ],
    });
    expect(basketOrders(result, settings).map((order) => order.supplier)).toEqual(["North", "East"]);
    expect(() => basketOrders(original, settings)).toThrow(/recalculate/i);
    const report = basketReport(result, settings);
    expect(report).toMatchObject({ unavailable: 1, switched: 2, held: 0, saving: -275 });
    expect(JSON.stringify(report)).not.toMatch(/West|East|North/);
  });

  it("does not drop uncovered products or promote ineligible alternatives", () => {
    const options = [...rows, { ...quote("B", "North", 0), stock: "0" }];
    for (const unavailable of [
      ["West", "East"],
      ["West", "East", "North"],
    ]) {
      const settings = { ...rules, unavailable };
      const result = planBasket(options, settings);
      expect(result).toMatchObject({ plan: null, saving: null, base: { total: 1025 } });
      expect(result.frontier.map(pointTotal)).toEqual([null, null, null]);
      expect(result.items.every((item) => item.status === "unplanned" && !item.chosen)).toBe(true);
      expect(() => basketOrders(result, settings)).toThrow();
    }
  });

  it("preserves the existing distinction between held, omitted and uncovered items", () => {
    const settings = { ...rules, unavailable: ["West"], quantities: [{ sku: "B", quantity: 0 }] };
    const data = [...rows, { ...quote("C", "West", 3, "current"), expires: "2026-06-11" }];
    const result = planBasket(data, settings);
    expect(result.items.map((item) => item.status)).toEqual(["switch", "excluded", "held"]);
    expect(result.plan).toMatchObject({ total: 600 });
    expect(() => basketOrders(result, settings)).toThrow(/held/);
  });

  it("matches exact trimmed names in this currency, including ordinary prototype names", () => {
    const data = [
      quote("A", " West ", 3, "current"),
      quote("A", "__proto__", 0),
      quote("B", "west", 2, "current"),
      { ...quote("A", "Elsewhere", 1), currency: "GBP" },
    ];
    const settings = { ...rules, unavailable: [" West ", " __proto__ "] };
    expect(validateBasketSettings(settings).unavailable).toEqual(["West", "__proto__"]);
    expect(planBasket(data, settings).plan).toBeNull();
    expect(planBasket(data, { ...rules, unavailable: ["West"] }).plan).toMatchObject({ total: 200 });
    for (const name of ["Elsewhere", "WEST", "Missing"]) {
      expect(() => planBasket(data, { ...rules, unavailable: [name] })).toThrow(/unavailable supplier/);
    }
  });

  it("accepts ten distinct suppliers and rejects malformed lists", () => {
    const ten = Array.from({ length: 10 }, (_, i) => "Buyer " + i);
    expect(validateBasketSettings({ ...rules, unavailable: ten }).unavailable).toEqual(ten);
    for (const unavailable of [null, {}, "West", [" "], [5], [null], ["West", " West"], [...ten, "11"]]) {
      expect(() => validateBasketSettings({ ...rules, unavailable })).toThrow(/unavailable/);
    }
  });

  it("keeps unconstrained plans byte-compatible and exports an explicit v2 only for outages", () => {
    const empty = { ...rules, unavailable: [] };
    expect(validateBasketSettings(empty)).toEqual(rules);
    expect(writePlan(empty)).toBe(JSON.stringify({ version: 1, settings: rules }, null, 2) + "\n");
    expect(readPlan(writePlan(empty))).toEqual(rules);
    expect(basketReport(planBasket(rows, empty), empty)).not.toHaveProperty("unavailable");
    const unavailable = ['A: "Café"', "__proto__", "West"];
    const text = writePlan({ ...rules, unavailable, privateNotes: "Classified" });
    expect(JSON.parse(text)).toEqual({ version: 2, settings: { ...rules, unavailable } });
    expect(readPlan(text)).toEqual({ ...rules, unavailable });
    expect(() => readPlan(text.replace('"unavailable":', '"unavaila\\u0062le":[],"unavailable":'))).toThrow(
      /once/,
    );
  });

  it("rejects empty or missing v2 exclusions, v1 additions and unrecognised settings", () => {
    const settings = { ...rules, unavailable: ["West"] };
    for (const plan of [
      { version: 1, settings },
      { version: 2, settings: rules },
      { version: 2, settings: { ...rules, unavailable: [] } },
      { version: 2, settings: { ...rules, unavailable: "West" } },
      { version: 2, settings: { ...rules, unavailable: ["West", " West"] } },
      { version: 2, settings: { ...settings, extras: true } },
      { version: 3, settings },
    ])
      expect(() => readPlan(JSON.stringify(plan))).toThrow();
  });
});

it("matches exhaustive allocations for every supplier outage combination and limit", () => {
  const vendors = ["West", "East", "North", "South"];
  const quantities = [3, 5, 4];
  const offers = quantities.map((_, i) =>
    vendors.map((supplier, j) => ({
      ...quote(String(i), supplier, 1 + ((5 * i + 7 * j) % 9), i === j ? "current" : "offer"),
      pack: String(1 + ((i + j) % 3)),
      freight: String((i + 2 * j) % 4),
    })),
  );
  const fees = [...rules.fees, { supplier: "South", amount: 360 }];
  for (let mask = 0; mask < 16; mask++) {
    const unavailable = vendors.filter((_, i) => mask & (1 << i));
    const minima = vendors.map(() => Infinity);
    for (const a of offers[0])
      for (const b of offers[1])
        for (const c of offers[2]) {
          const assignment = [a, b, c];
          const used = new Set(assignment.map((row) => row.supplier));
          if (unavailable.some((supplier) => used.has(supplier))) continue;
          let total = 0;
          for (const [i, line] of assignment.entries()) {
            total += Math.ceil(quantities[i] / Number(line.pack)) * Number(line.price) * 100;
            if (!fees.some((fee) => fee.supplier === line.supplier)) total += Number(line.freight) * 100;
          }
          for (const fee of fees) if (used.has(fee.supplier)) total += fee.amount;
          for (let i = used.size - 1; i < vendors.length; i++) minima[i] = Math.min(minima[i], total);
        }
    const expected = minima.map((n) => (Number.isFinite(n) ? n : null));
    for (let i = 0; i < vendors.length; i++) {
      const result = planBasket(offers.flat(), {
        ...rules,
        quantities: quantities.map((quantity, i) => ({ sku: String(i), quantity })),
        fees,
        unavailable,
        limit: i + 1,
      });
      expect(result.frontier.map(pointTotal)).toEqual(expected);
      expect(result.plan?.total ?? null).toBe(expected[i]);
      for (const order of result.plan?.orders ?? []) expect(unavailable).not.toContain(order.supplier);
    }
  }
});
