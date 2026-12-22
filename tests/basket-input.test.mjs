import { describe, expect, it } from "vitest";
import { parseDemand, readPlan, writePlan } from "../docs/basket-input.js";
import { MAX_BASKET_FEE } from "../docs/basket-model.js";

const settings = {
  asOf: "2026-06-15",
  currency: "AUD",
  quantity: 5,
  limit: 3,
  maxAge: 14,
  quantities: [
    { sku: 'Item:1"', quantity: 2 },
    { sku: "b", quantity: 0 },
  ],
  fees: [{ supplier: 'ACME: \\ "AU"', amount: 1204 }],
};
const encode = (s) => JSON.stringify({ version: 1, settings: s });

describe("Demand replacement", () => {
  it("fills every missing SKU with zero, preserves IDs and matches trimmed, case-sensitive keys", () => {
    const text = '\uFEFFQuantity,SKU,Notes\r\n10000,"A,B",ok\r\n02, 0005 ,\r\n0,X,skip';
    expect(parseDemand(text, [" 0005 ", "X", "", "x", "A,B"])).toEqual([
      { sku: "0005", quantity: 2 },
      { sku: "X", quantity: 0 },
      { sku: "x", quantity: 0 },
      { sku: "A,B", quantity: 10000 },
    ]);
  });
  it("accepts a flat JSON array and treats special property names as plain data", () => {
    const skus = ["__proto__", "constructor"];
    const text = JSON.stringify([
      { SKU: "constructor", Quantity: 7 },
      { SKU: "__proto__", Quantity: " 8 " },
    ]);
    expect(parseDemand(text, skus)).toEqual([
      { sku: "__proto__", quantity: 8 },
      { sku: "constructor", quantity: 7 },
    ]);
  });
  it.each([
    ["header only", "SKU,Quantity"],
    ["missing header", "SKU,Units\nA,1"],
    ["case mismatch", "SKU,Quantity\na,1"],
    ["absent SKU", "SKU,Quantity\n ,1"],
    ["unknown SKU", "SKU,Quantity\nprivate-item,3"],
    ["duplicate after trim", "SKU,Quantity\nA,0\n A,2"],
    ["duplicate JSON key", '[{"SKU":"A","Quantity":0,"Quantity":2}]'],
    ["empty quantity", "SKU,Quantity\nA,"],
    ["missing JSON value", '[{"SKU":"A","Quantity":2},{"SKU":"B"}]'],
    ["negative", "SKU,Quantity\nA,-1"],
    ["decimal", "SKU,Quantity\nA,1.5"],
    ["over limit", "SKU,Quantity\nA,10001"],
  ])("rejects %s without returning a partial list", (_, text) => {
    expect(() => parseDemand(text, ["A", "B"])).toThrow();
  });
});

describe("Versioned basket plan", () => {
  it("preserves exact identifiers and integer fee amounts through a UTF-8 round trip", () => {
    const text = writePlan(settings);
    expect(JSON.parse(text)).toEqual({ version: 1, settings });
    expect(readPlan("\uFEFF" + text)).toEqual(settings);
  });
  it("exports only the settings needed to reproduce the plan", () => {
    const text = writePlan({ ...settings, source: "private", quotes: [{ title: "private" }] });
    expect(text).not.toContain("private");
  });
  it("rejects duplicate property names even after Unicode unescaping", () => {
    const text = encode(settings);
    for (const invalid of [
      text.replace('"version":1', '"version":2,"vers\\u0069on":1'),
      text.replace('"quantity":2', '"quantity":1,"quantity":2'),
      text.replace('"amount":1204', '"amount":0,"amount":1204'),
    ])
      expect(() => readPlan(invalid)).toThrow(/once/);
  });
  it("uses the same byte bound on import and export", () => {
    const text = encode(settings);
    expect(readPlan(text.padEnd(512 * 1024))).toEqual(settings);
    expect(() => readPlan(text.padEnd(512 * 1024 + 1))).toThrow(/512/);
    const quantities = Array.from({ length: 100 }, (_, i) => ({ sku: "葉".repeat(2000) + i, quantity: 10 }));
    expect(() => writePlan({ ...settings, quantities })).toThrow(/512/);
  });
  it("requires the exact version and every expected field", () => {
    for (const invalid of [
      "[bad",
      JSON.stringify({ ...settings }),
      JSON.stringify({ version: 2, settings }),
      JSON.stringify({ version: 1, settings, metadata: 1 }),
      encode({ ...settings, limit: undefined }),
      encode({ ...settings, costs: [] }),
      encode({ ...settings, fees: [{ supplier: "A", amount: 1, title: "private" }] }),
      encode({ ...settings, quantities: [{ sku: "A", quantity: 3, price: 1 }] }),
    ])
      expect(() => readPlan(invalid)).toThrow();
  });
  it("validates numeric and date inputs, duplicate overrides and identifiers", () => {
    for (const fields of [
      { maxAge: 366 },
      { quantity: 0 },
      { limit: 11 },
      { asOf: "2026-02-29" },
      { currency: "ZZZ" },
      { quantities: [{ sku: "A", quantity: "2" }] },
      {
        quantities: [
          { sku: "A", quantity: 0 },
          { sku: " A ", quantity: 3 },
        ],
      },
      { fees: [{ supplier: "", amount: 5 }] },
      { fees: [{ supplier: "ACME", amount: 1.5 }] },
      { fees: [{ supplier: "ACME", amount: MAX_BASKET_FEE + 1 }] },
    ])
      expect(() => readPlan(encode({ ...settings, ...fields }))).toThrow();
  });
});
