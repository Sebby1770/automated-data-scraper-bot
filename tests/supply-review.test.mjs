import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "csv-parse/sync";
import { parseSnapshot } from "../docs/snapshot-model.js";
import { mapSupply } from "../docs/supply-mapping.js";
import {
  changesSince,
  reviewCsv,
  scenario,
  scaleFor,
  shortlistGroups,
  summaryReport,
} from "../docs/supply-review.js";

const csv = readFileSync(new URL("../docs/assets/supplier-offers.csv", import.meta.url), "utf8");
const rows = mapSupply(parseSnapshot(csv));
const defaults = { quantity: 10, asOf: "2026-06-15", maxAge: 14 };
const view = scenario(rows, defaults);

describe("Supplier review and export", () => {
  it("reconciles each currency and counts each recommended line once", () => {
    const saved = new Set([0, 1]);
    const lines = parse(reviewCsv(view, saved), { columns: true });
    expect(lines).toHaveLength(39);
    expect(lines.map((l) => +l.DataRow)).toEqual(rows.map((_, i) => i + 1));
    expect(lines.filter((l) => l.Shortlisted === "Yes").map((l) => l.SKU)).toEqual(["TR-1001", "TR-1002"]);
    expect(lines.filter((l) => l.Eligibility === "excluded")).toHaveLength(8);
    expect(
      lines
        .filter((l) => l.Decision === "held")
        .every((l) => l.EstimatedSaving === "" && l.Recommended === "No"),
    ).toBe(true);
    expect(view.summary).toMatchObject({ switch: 7, keep: 4, held: 3, excluded: 8 });
    for (const { currency, count, planned, baseline, saving } of view.summary.currencies) {
      const chosen = lines.filter((l) => l.Recommended === "Yes" && l.Currency === currency);
      expect(chosen).toHaveLength(count);
      expect(chosen.reduce((n, l) => n + Math.round(Number(l.Delivered) * 100), 0)).toBe(planned);
      expect(chosen.reduce((n, l) => n + Math.round(Number(l.EstimatedSaving) * 100), 0)).toBe(saving);
      expect(baseline - planned).toBe(saving);
    }
    expect(view.summary.currencies.map((t) => t.saving)).toEqual([111400, 6000]);
  });
  it("does not include held or more expensive products in the shortlist", () => {
    const selected = shortlistGroups(view, new Set([0, 3, 4, 9, 10, 12]));
    expect(selected.map((g) => g.sku)).toEqual(["TR-1001", "TR-1010"]);
  });
  it("compares a common basket and detects a change of winning supplier", () => {
    const rules = { ...defaults, quantity: 11 };
    const group = rows.filter((r) => r.sku === "TR-1001" || r.sku === "BK-2001");
    const book = group.find((r) => r.sku === "BK-2001" && r.role === "offer");
    const items = group.map((r) => (r === book ? { ...r, stock: "10" } : r));
    const old = scenario(items, defaults);
    const current = scenario(items, rules);
    const diff = changesSince(old, current);
    expect(diff.changes.size).toBe(2);
    expect(diff.suppliers).toBe(1);
    expect(diff.held).toBe(1);
    expect(diff.commonProducts).toEqual([
      { currency: "AUD", count: 1, pinnedSaving: 45500, currentSaving: 34400 },
    ]);
    expect(changesSince(current, old).recovered).toBe(1);
    const report = summaryReport(current, old, false);
    expect(report.commonProducts).toEqual(diff.commonProducts);
    expect(JSON.stringify(report)).not.toMatch(/TR-1001|BK-2001|Alpine|tent|Books/);
    expect(report.pinned.quantity).toBe(10);
  });
  it("keeps an empty common basket distinct from a zero saving", () => {
    const after = scenario(rows, { ...defaults, maxAge: 0 });
    const report = summaryReport(after, view, false);
    expect(report.commonProducts).toEqual([]);
    expect(report.newHolds).toBe(11);
    expect(report.currencies).toEqual([]);
    expect(report.products).toBe(14);
  });
  it("neutralises formulas and quotes embedded delimiters in the complete export", () => {
    const input = rows
      .slice(0, 2)
      .map((l) => ({ ...l, title: "=2+2", sku: 'A,"x"', supplier: "@" + l.supplier }));
    const record = parse(reviewCsv(scenario(input, defaults), new Set()), { columns: true })[0];
    expect(record.Title).toBe("'=2+2");
    expect(record.SKU).toBe('A,"x"');
    expect(record.Supplier).toMatch(/^'@/);
  });
  it("samples a bounded, increasing quantity scale that covers the requested units", () => {
    for (const quantity of [1, 25, 26, 50, 198, 850, 4999, 9999, 10000]) {
      const points = scaleFor(quantity);
      expect(points[0]).toBe(1);
      expect(points.at(-1)).toBeGreaterThanOrEqual(quantity);
      expect(points.at(-1)).toBeLessThanOrEqual(10000);
      expect(points.length).toBeLessThanOrEqual(26);
      expect(points.every((n, i) => i === 0 || n > points[i - 1])).toBe(true);
    }
  });
});
