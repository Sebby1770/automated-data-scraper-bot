import { describe, expect, it } from "vitest";
import { rankSupply } from "../docs/supply-model.js";
import { orderBuckets, draftLines, draftFiles } from "../docs/supply-draft.js";
import { importRequest, parseOrders } from "../src/outcomes.ts";
import { ReviewStore } from "../src/review-store.ts";

const options = { quantity: 10, maxAge: 10, asOf: "2026-06-15" };
function product(sku = "0001", supplier = "Watt", currency = "AUD", title = "Map, blue") {
  const common = {
    sku,
    title,
    currency,
    variant: "XL",
    stock: "100",
    observed: "2026-06-11",
    expires: "2026-06-30",
  };
  return [
    { ...common, supplier: "First", role: "current", pack: "1", price: "11.62", freight: "0.99" },
    { ...common, supplier, role: "offer", pack: "3", price: "20.02", freight: "11.21" },
  ];
}
const grouped = (rows) => rankSupply(rows, options).groups;
const asLines = (rows) => draftLines(orderBuckets(grouped(rows))[0], 10, false);

describe("Supplier desk to private order preview", () => {
  it("separates vendors and currencies and rejects a mixed or out-of-date order", () => {
    const groups = grouped([
      ...product("a"),
      ...product("b", "Other"),
      ...product("c", "Watt", "GBP"),
      ...product("d"),
    ]);
    const buckets = orderBuckets(groups);
    expect(buckets.map((b) => [b.supplier, b.currency, b.groups.length])).toEqual([
      ["Watt", "AUD", 2],
      ["Other", "AUD", 1],
      ["Watt", "GBP", 1],
    ]);
    expect(() => draftLines(buckets[0], 12, false)).toThrow(/review/i);
    expect(() => draftLines({ ...buckets[0], groups }, 10, false)).toThrow(/review/i);
    expect(() => draftLines({ ...buckets[0], groups: [groups[0], groups[0]] }, 10, false)).toThrow(
      /duplicate/i,
    );
    expect(() => orderBuckets(grouped(product().slice(0, 1)))).toThrow(/eligible/i);
  });
  it("preserves precision, identifiers, blank invoice and quote terms across the actual ledger import", () => {
    const lines = asLines([...product("0001", 'A, "B"'), ...product("0002", 'A, "B"')]);
    const exportCsv = (selected) => draftFiles(selected, "My ERP", "000-001")[0].csv;
    const csv = exportCsv(lines);
    const rows = parseOrders(csv);
    expect(rows[0]).toMatchObject({
      source: "My ERP",
      order: "000-001",
      line: "0001",
      revision: 1,
      caseId: "",
      invoice: "",
      title: 'Map, blue · XL · First → A, "B"',
      input: {
        quantity: 10,
        invoiceTotal: null,
        cancelled: false,
        baseline: { product: "0001", currency: "AUD", pack: 1, unit: 1162, freight: 99 },
        offer: { product: "0001", currency: "AUD", pack: 3, unit: 2002, freight: 1121 },
      },
    });
    const actor = { name: "Buyer", workspace: "pilot" };
    const db = new ReviewStore(":memory:");
    try {
      const preview = db.importOutcomes(actor, "test", { csv, commit: false });
      expect(preview.totals[0]).toMatchObject({
        estimated: 2 * (11719 - 9129),
        estimatedCount: 2,
        verified: 0,
      });
      db.importOutcomes(actor, "test", { csv, commit: true, previewHash: preview.previewHash });
      const retry = db.importOutcomes(actor, "test", {
        csv: exportCsv(lines.slice().reverse()),
        commit: false,
      });
      expect(retry.changes).toEqual({ inserted: 0, updated: 0, unchanged: 2 });
    } finally {
      db.close();
    }
  });
  it("marks synthetic order lines and preserves a stable SKU without a product title", () => {
    const bucket = orderBuckets(grouped(product("0005", "Watt", "USD", "")))[0];
    const rows = parseOrders(draftFiles(draftLines(bucket, 10, true), "Test", "PO-1")[0].csv);
    expect(rows[0].title).toMatch(/^Sample · 0005 · XL/);
    expect(rows[0].line).toBe("0005");
  });
  it("blocks formula prefixes, control characters and fields too long for Outcomes", () => {
    const line = asLines(product());
    for (const code of ["", " =X", "\u200b+3", "-12", "＠Bad", "x\ny", "O".repeat(101)]) {
      expect(() => draftFiles(line, code, "PO")).toThrow(/source/);
      expect(() => draftFiles(line, "ERP", code)).toThrow(/order number/);
    }
    for (const sku of ["＠Bad", "-001", "broken\ud800", "O".repeat(101)])
      expect(() => asLines(product(sku))).toThrow(/SKU/);
    expect(() => asLines(product("1", "W", "AUD", "=VALUE()"))).toThrow(/formula/);
    expect(() => asLines(product("1", "W", "AUD", "a".repeat(400)))).toThrow(/400/);
    expect(() => draftFiles([], "ERP", "PO")).toThrow();
  });
  it.each(["small", "wide"])(
    "splits %s files within both private import limits without losing a line",
    (mode) => {
      const rows = Array.from({ length: 520 }, (_, i) =>
        product("k" + i, "West", "EUR", mode === "wide" ? "漢".repeat(320) : "Item"),
      ).flat();
      const files = draftFiles(asLines(rows), "Desk", "PO1");
      expect(files.length).toBeGreaterThan(1);
      if (mode === "small") expect(files[0].count).toBe(500);
      if (mode === "wide") expect(files[0].count).toBeLessThan(100);
      const purchases = files.flatMap(({ csv, bytes, count }) => {
        expect(importRequest.safeParse({ csv, commit: false }).success).toBe(true);
        expect(bytes).toBeLessThanOrEqual(96 * 1024);
        const purchases = parseOrders(csv);
        expect(purchases.length).toBe(count);
        return purchases;
      });
      expect(purchases.map((row) => row.line)).toEqual(Array.from({ length: 520 }, (_, i) => "k" + i));
    },
  );
});
