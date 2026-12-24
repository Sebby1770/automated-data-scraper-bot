import { describe, expect, it } from "vitest";
import { compareBasket, stressBasket } from "../docs/basket-stress.js";

const rules = { asOf: "2028-02-27", maxAge: 30, quantity: 1, currency: "AUD", limit: 3 };

function quote(sku: string, supplier: string, price: string, options: Record<string, string> = {}) {
  return {
    sku,
    title: "Item " + sku,
    variant: "Standard",
    supplier,
    price,
    pack: "1",
    stock: "100",
    freight: "0",
    observed: "2028-02-20",
    expires: "2028-03-20",
    role: "current",
    currency: "AUD",
    ...options,
  };
}

function offer(sku: string, supplier: string, price: string, options: Record<string, string> = {}) {
  return quote(sku, supplier, price, { role: "offer", ...options });
}

describe("Supplier outages", () => {
  it("tests only chosen suppliers by descending delivered spend, preserving existing exclusions", () => {
    const settings = {
      ...rules,
      unavailable: [" Hidden "],
      quantities: [{ sku: "Skip", quantity: 0 }],
      fees: [{ supplier: "Small", amount: 150 }],
    };
    const rows = [
      quote("Skip", "Spare", "50"),
      quote("A", "Large", "2"),
      offer("A", "Hidden", "0"),
      offer("A", "Spare", "4"),
      quote("B", "Small", "1"),
      offer("B", "Large", "4"),
    ];
    const original = structuredClone({ rows, settings });
    const { base, outages } = stressBasket(rows, settings);
    expect(base).toMatchObject({ complete: true, total: 450, changed: 0, delta: 0, minimumLimit: 1 });
    expect(base.changes.map((c) => c.index)).toEqual([1, 2]);
    expect(outages).toMatchObject([
      {
        supplier: "Small",
        total: 600,
        delta: 150,
        changed: 1,
        settings: { unavailable: ["Hidden", "Small"] },
      },
      {
        supplier: "Large",
        total: 650,
        delta: 200,
        changed: 1,
        settings: { unavailable: ["Hidden", "Large"] },
      },
    ]);
    for (const outage of outages) {
      expect(outage).not.toHaveProperty("result");
      expect(outage).not.toHaveProperty("changes");
      expect({ ...compareBasket(rows, settings, outage.settings), supplier: outage.supplier }).toMatchObject(
        outage,
      );
    }
    expect({ rows, settings }).toEqual(original);
  });

  it("reports freight reallocations even on unchanged products and reconciles all signed deltas", () => {
    const settings = { ...rules, fees: [{ supplier: "B", amount: 11 }] };
    const rows = [quote("X", "A", "1"), offer("X", "B", "2"), quote("Y", "B", "3")];
    const trial = compareBasket(rows, settings, { ...settings, unavailable: ["A"] });
    expect(trial).toMatchObject({
      complete: true,
      held: 0,
      uncovered: 0,
      total: 511,
      delta: 100,
      changed: 1,
    });
    expect(trial.changes).toEqual([
      {
        index: 0,
        sku: "X",
        title: "Item X",
        from: "A",
        to: "B",
        before: 100,
        after: 204,
        delta: 104,
        changed: true,
        uncovered: false,
      },
      {
        index: 1,
        sku: "Y",
        title: "Item Y",
        from: "B",
        to: "B",
        before: 311,
        after: 307,
        delta: -4,
        changed: false,
        uncovered: false,
      },
    ]);
  });

  it("distinguishes an infeasible cap from a product without a backup", () => {
    const rows = [
      quote("A", "X", "1"),
      offer("A", "Y", "3"),
      quote("B", "X", "1"),
      offer("B", "Z", "2"),
      offer("B", "Y", "0", { stock: "0" }),
    ];
    const limit = { ...rules, limit: 1 };
    const blocked = compareBasket(rows, limit, { ...limit, unavailable: ["X"] });
    expect(blocked).toMatchObject({
      total: null,
      delta: null,
      changed: 0,
      held: 0,
      uncovered: 0,
      complete: false,
      minimumLimit: 2,
    });
    const feasible = compareBasket(rows, limit, { ...limit, limit: 2, unavailable: ["X"] });
    expect(feasible).toMatchObject({ complete: true, total: 500, delta: 300, changed: 2 });
    const missing = compareBasket(rows, rules, { ...rules, unavailable: ["X", "Z"] });
    expect(missing).toMatchObject({
      total: null,
      delta: null,
      changed: 0,
      held: 0,
      uncovered: 1,
      minimumLimit: null,
    });
    expect(missing.changes).toMatchObject([
      { sku: "A", from: "X", to: null, after: null, delta: null, uncovered: false },
      { sku: "B", from: "X", to: null, after: null, delta: null, uncovered: true },
    ]);
  });

  it("counts held and uncovered separately and never compares a partial total", () => {
    const rows = [
      quote("X", "Left", "1", { expires: rules.asOf }),
      quote("Y", "Right", "2"),
      offer("Y", "Third", "1"),
    ];
    const tomorrow = { ...rules, asOf: "2028-02-28" };
    const partial = compareBasket(rows, rules, tomorrow);
    expect(partial).toMatchObject({
      complete: false,
      held: 1,
      uncovered: 0,
      total: null,
      delta: null,
      minimumLimit: null,
    });
    expect(partial.changes).toMatchObject([
      { sku: "X", from: "Left", to: null, after: null, delta: null, uncovered: false },
      { sku: "Y", from: "Third", to: "Third", after: 100, delta: null, uncovered: false },
    ]);
    const blocked = compareBasket(rows, rules, { ...tomorrow, unavailable: ["Left", "Right", "Third"] });
    expect(blocked).toMatchObject({ held: 1, uncovered: 1, complete: false, minimumLimit: null });
    const restored = compareBasket(rows, tomorrow, rules);
    expect(restored).toMatchObject({ complete: true, total: 200, delta: null, changed: 0 });
    expect(restored.changes.every((c) => c.delta === null)).toBe(true);
  });

  it("handles free orders, no demand and restoration of all suppliers", () => {
    const rows = [quote("Item", "__proto__", "0")];
    const { base, outages } = stressBasket(rows, rules);
    expect(base).toMatchObject({ complete: true, minimumLimit: 1, total: 0, delta: 0 });
    expect(outages).toMatchObject([{ supplier: "__proto__", complete: false, uncovered: 1, total: null }]);
    const free = compareBasket(rows, outages[0].settings, rules);
    expect(free).toMatchObject({ complete: true, total: 0, delta: null });
    const empty = stressBasket(rows, { ...rules, quantities: [{ sku: "Item", quantity: 0 }] });
    expect(empty.base).toMatchObject({ complete: false, changes: [], minimumLimit: null, total: null });
    expect(empty.outages).toEqual([]);
  });

  it("requires the same demand, currency, age and fees, regardless of override order", () => {
    const rows = [quote("X", "A", "1"), quote("Y", "B", "2")];
    const quantities = [
      { sku: "X", quantity: 2 },
      { sku: "Y", quantity: 3 },
    ];
    const fees = [
      { supplier: "A", amount: 10 },
      { supplier: "B", amount: 50 },
    ];
    const settings = { ...rules, quantities, fees };
    const reordered = { ...settings, quantities: [...quantities].reverse(), fees: [...fees].reverse() };
    expect(compareBasket(rows, settings, reordered).delta).toBe(0);
    for (const change of [
      { currency: "GBP" },
      { maxAge: 3 },
      { quantity: 3 },
      { fees: [] },
      { fees: [{ supplier: "A", amount: 0 }, fees[1]] },
      { quantities: [quantities[0], { sku: "Y", quantity: 1 }] },
    ])
      expect(() => compareBasket(rows, settings, { ...settings, ...change })).toThrow(/Change only/);
    expect(() => compareBasket(rows, settings, { ...settings, unavailable: ["Ghost"] })).toThrow(/supplier/);
  });
});

describe("Delaying a purchase", () => {
  it("observes inclusive UTC validity, future offers, age cutoffs and leap days", () => {
    const rows = [
      quote("A", "Current", "8", { observed: "2028-02-27", expires: "2028-03-05" }),
      offer("A", "Old", "5", { observed: "2028-02-20" }),
      offer("A", "New", "3", { observed: "2028-02-29", expires: "2028-03-01" }),
    ];
    const { delays } = stressBasket(rows, { ...rules, maxAge: 8 });
    expect(delays).toHaveLength(14);
    expect(delays.slice(0, 4)).toMatchObject([
      { days: 1, settings: { asOf: "2028-02-28" }, total: 500, delta: 0, changed: 0 },
      { days: 2, settings: { asOf: "2028-02-29" }, total: 300, delta: -200, changed: 1 },
      { days: 3, settings: { asOf: "2028-03-01" }, total: 300, delta: -200, changed: 1 },
      { days: 4, settings: { asOf: "2028-03-02" }, total: 800, delta: 300, changed: 1 },
    ]);
    expect(delays[6]).toMatchObject({ days: 7, total: 800, complete: true });
    expect(delays[7]).toMatchObject({ days: 8, total: null, delta: null, held: 1, complete: false });
    expect(delays[13]).toMatchObject({ days: 14, settings: { asOf: "2028-03-12" } });
  });

  it("matches fresh replanning every day as future references recover and age limits lapse", () => {
    const rows = [
      quote("A", "X", "0", { observed: "2028-02-28" }),
      quote("B", "X", "7", { observed: "2028-02-26" }),
      offer("B", "Y", "2", { observed: "2028-03-03" }),
      offer("B", "Z", "1", { observed: "2028-02-26" }),
      quote("C", "W", "1", { observed: "bad" }),
    ];
    const settings = {
      ...rules,
      maxAge: 9,
      quantities: [{ sku: "C", quantity: 0 }],
      unavailable: ["Z"],
    };
    const { base, delays } = stressBasket(rows, settings);
    expect(base.held).toBe(1);
    expect(delays[0]).toMatchObject({ total: 700, delta: null, complete: true });
    expect(delays[4]).toMatchObject({ total: 200, delta: null, complete: true });
    expect(delays[8]).toMatchObject({ held: 1, total: null, complete: false });
    for (const { days, ...delay } of delays) {
      expect(days).toBeGreaterThan(0);
      expect(delay).not.toHaveProperty("result");
      expect(delay).not.toHaveProperty("changes");
      expect(compareBasket(rows, settings, delay.settings)).toMatchObject(delay);
    }
  });

  it("stops on the last representable date", () => {
    const settings = { ...rules, asOf: "9999-12-29" };
    const rows = [quote("X", "A", "1", { observed: settings.asOf, expires: "9999-12-31" })];
    const { delays } = stressBasket(rows, settings);
    expect(delays.map((d) => d.settings.asOf)).toEqual(["9999-12-30", "9999-12-31"]);
    expect(stressBasket(rows, delays[1].settings).delays).toEqual([]);
  });
});
