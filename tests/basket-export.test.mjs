import { parse } from "csv-parse/sync";
import { describe, expect, it } from "vitest";
import { allocatedLines, basketCsv, basketOrders, basketReport, orderFiles } from "../docs/basket-export.js";
import { planBasket } from "../docs/basket-model.js";
import { parseOrders, importRequest } from "../src/outcomes.ts";
import { ReviewStore } from "../src/review-store.ts";

function quote(sku, price = "10", supplier = "Original", pack = "1") {
  return {
    sku,
    title: 'Trail, "blue"',
    variant: "Regular",
    currency: "AUD",
    supplier,
    pack,
    price,
    role: supplier === "Original" ? "current" : "offer",
    freight: supplier === "Second" ? "0.02" : "",
    observed: "2026-06-01",
    expires: "2026-06-30",
    stock: "100",
  };
}
const rules = {
  asOf: "2026-06-07",
  maxAge: 14,
  currency: "AUD",
  quantity: 1,
  limit: 3,
  quantities: [],
  fees: [{ supplier: "Original", amount: 1 }],
};
const settings = {
  ...rules,
  quantities: [
    { sku: "D", quantity: 2 },
    { sku: "Skip", quantity: 0 },
  ],
  fees: [...rules.fees, { supplier: "First", amount: 1 }],
};
const rows = [
  quote("B"),
  quote("B", "3", "Second"),
  quote("D", "5"),
  quote("D", "4", "First", "2"),
  quote("A"),
  quote("A", "4", "First"),
  quote("C"),
  quote("Skip"),
];

describe("basket reconciliation", () => {
  it("splits each supplier's delivery separately, resolving tied cents in SKU order", () => {
    for (const order of [rows, [...rows].reverse()]) {
      const result = planBasket(order, settings);
      const costs = allocatedLines(result, settings);
      const byKey = Object.fromEntries(result.items.map((item, i) => [item.sku, costs[i]]));
      expect(result.base.total).toBe(4001);
      expect(result.plan.total).toBe(2104);
      expect(byKey).toMatchObject({
        A: { base: { freight: 1 }, plan: { freight: 1 }, saving: 600 },
        B: { base: { freight: 0 }, plan: { freight: 2 }, saving: 698 },
        C: { base: { freight: 0 }, plan: { freight: 1 }, saving: -1 },
        D: { base: { freight: 0 }, plan: { freight: 0 }, saving: 600 },
        Skip: { base: null, plan: null, saving: null },
      });
      expect(costs.reduce((n, row) => n + (row.saving ?? 0), 0)).toBe(result.saving);
    }
  });

  it("allocates by goods value and evenly for no-charge merchandise", () => {
    const overrides = { ...rules, fees: [{ supplier: "Original", amount: 5 }] };
    const fees = (prices) =>
      allocatedLines(
        planBasket(
          prices.map((p, i) => quote(String(i), p)),
          overrides,
        ),
        overrides,
      ).map((item) => item.plan.freight);
    expect(fees(["0", "2", "4"])).toEqual([0, 2, 3]);
    expect(fees(["0", "0", "0"])).toEqual([2, 2, 1]);
    expect(fees(["1", "2", "3"])).toEqual([1, 2, 2]);
  });

  it("keeps an aggregate report private and reconciles the complete review CSV", () => {
    const result = planBasket(rows, settings);
    const report = basketReport(result, settings);
    expect(report).toMatchObject({
      moneyUnit: "minor",
      requested: 4,
      excluded: 1,
      kept: 1,
      switched: 3,
      saving: 1897,
      base: { goods: 4000, freight: 1, suppliers: 1, total: 4001 },
      plan: { goods: 2100, freight: 4, suppliers: 3, total: 2104 },
    });
    expect(JSON.stringify(report)).not.toMatch(
      /Original|First|Second|Skip|Trail|blue|Regular|SKU|orders|quantities/i,
    );
    const lines = parse(basketCsv(result, settings), { columns: true });
    expect(lines).toHaveLength(5);
    expect(lines.find((l) => l.SKU === "C")).toMatchObject({
      Decision: "keep",
      CurrentFreight: "0.00",
      ChosenFreight: "0.01",
      Saving: "-0.01",
    });
    expect(lines.find((l) => l.SKU === "Skip")).toMatchObject({
      Decision: "excluded",
      CurrentTotal: "",
      ChosenTotal: "",
      Saving: "",
    });
    const sum = (key) => lines.reduce((n, l) => n + Math.round(100 * Number(l[key])), 0);
    expect(sum("Saving")).toBe(report.saving);
    expect(sum("CurrentTotal")).toBe(report.base.total);
    expect(sum("ChosenTotal")).toBe(report.plan.total);
  });

  it("round trips mixed quantities and negative lines through the actual private ledger", () => {
    const result = planBasket(rows, settings);
    const drafts = basketOrders(result, settings, true);
    expect(drafts).toHaveLength(3);
    const actor = { name: "Buyer", workspace: "pilot" };
    const store = new ReviewStore(":memory:");
    try {
      for (const { lines, supplier } of drafts) {
        const [{ csv }] = orderFiles(lines, "Test ERP", "P-" + supplier);
        const parsed = parseOrders(csv);
        expect(
          parsed.every(
            (r) =>
              r.title.startsWith("Sample · ") &&
              r.caseId === "" &&
              !r.invoice &&
              r.revision === 1 &&
              r.input.invoiceTotal === null,
          ),
        ).toBe(true);
        if (supplier === "First") {
          expect(parsed.find((l) => l.line === "D").input).toMatchObject({
            quantity: 2,
            offer: { pack: 2, unit: 400, freight: 0 },
          });
          expect(parsed.find((l) => l.line === "A").input).toMatchObject({
            quantity: 1,
            offer: { pack: 1, unit: 400, freight: 1 },
          });
        }
        const preview = store.importOutcomes(actor, "test", { csv, commit: false });
        store.importOutcomes(actor, "test", { csv, commit: true, previewHash: preview.previewHash });
      }
      const retry = basketOrders(planBasket([...rows].reverse(), settings), settings, true)[0];
      const [{ csv }] = orderFiles(retry.lines, "Test ERP", "P-" + retry.supplier);
      const check = store.importOutcomes(actor, "test", { csv, commit: false });
      expect(check.totals).toMatchObject([{ estimated: result.saving, estimatedCount: 4, verified: 0 }]);
      expect(check.changes).toMatchObject({ inserted: 0, updated: 0, unchanged: retry.lines.length });
    } finally {
      store.close();
    }
  });
  it("blocks all draft files on held, infeasible, empty and stale plans", () => {
    const mixed = planBasket([...rows, { ...quote("Bad"), price: "" }], settings);
    const review = parse(basketCsv(mixed, settings), { columns: true });
    expect(review.find((r) => r.SKU === "Bad")).toMatchObject({
      Decision: "held",
      CurrentTotal: "",
      Saving: "",
    });
    expect(() => basketOrders(mixed, settings)).toThrow(/held/);
    const cap = { ...rules, limit: 1, fees: [] };
    const impossible = planBasket(
      [
        { ...quote("1"), freight: "0" },
        { ...quote("2"), supplier: "Other", freight: "0" },
      ],
      cap,
    );
    expect(basketReport(impossible, cap)).toMatchObject({ unplanned: 2, plan: null, saving: null });
    expect(allocatedLines(impossible, cap)[1]).toMatchObject({
      base: { total: 1000 },
      plan: null,
      saving: null,
    });
    expect(() => basketOrders(impossible, cap)).toThrow(/feasible/);
    const empty = { ...rules, quantities: [{ sku: "1", quantity: 0 }] };
    expect(() => basketOrders(planBasket([quote("1")], empty), empty)).toThrow();
    const result = planBasket(rows, settings);
    expect(() => basketOrders(result, { ...settings, fees: [] })).toThrow(/recalculate/i);
    expect(() => basketOrders(result, { ...settings, currency: "USD" })).toThrow(/recalculate/i);
  });
  it("protects formulas in the review and rejects unsafe purchase keys", () => {
    const malicious = planBasket([{ ...quote("=code"), title: "+title", variant: "@variant" }], rules);
    expect(parse(basketCsv(malicious, rules), { columns: true })[0]).toMatchObject({
      SKU: "'=code",
      Title: "'+title",
      Variant: "'@variant",
    });
    expect(() => basketOrders(malicious, rules)).toThrow(/formula/);
    const [draft] = basketOrders(planBasket(rows, settings), settings);
    expect(() => orderFiles(draft.lines, "", "PO")).toThrow(/source/);
    expect(() => orderFiles(draft.lines, "Test", "-PO")).toThrow(/order number/);
  });
  it("rejects mixed suppliers, repeated products, and changes to required quantities", () => {
    const result = planBasket(rows, settings);
    const [first, second] = basketOrders(result, settings);
    expect(() => orderFiles([...first.lines, ...second.lines], "ERP", "P1")).toThrow(/supplier/);
    expect(() => orderFiles([...first.lines, ...first.lines], "ERP", "P1")).toThrow(/duplicate/i);
    expect(() => basketOrders(result, { ...settings, quantity: 3 })).toThrow(/recalculate/i);
  });
  it("splits large orders at the ledger limits after allocating one delivery fee", () => {
    const goods = Array.from({ length: 510 }, (_, i) => ({ ...quote("sku" + i), title: "漢".repeat(100) }));
    const [draft] = basketOrders(planBasket(goods, rules), rules);
    const files = orderFiles(draft.lines, "ERP", "42");
    expect(files.length).toBeGreaterThan(2);
    const all = files.flatMap(({ csv }) => {
      expect(importRequest.safeParse({ csv, commit: false }).success).toBe(true);
      return parseOrders(csv);
    });
    expect(all).toHaveLength(goods.length);
    expect(all.reduce((n, l) => n + l.input.offer.freight, 0)).toBe(1);
  });
});
