import { parse } from "csv-parse/sync";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { evaluateRule } from "./rules.js";
import type { DataItem } from "./types.js";

export const cataloguePath = "docs/assets/pricing-replay.csv";
export const fixtureTime = "2026-12-01T09:10:00.000Z";

export function moneyInPence(text: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(text))
    throw new Error("Use non-negative GBP amounts with up to two decimals.");
  const [whole, fraction = ""] = text.split(".");
  const value = Number(whole + fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(value)) throw new Error("Amount exceeds supported range.");
  return value;
}

export function readCatalogue(file = cataloguePath) {
  const csv = readFileSync(file, "utf8");
  const rows = parse(csv, {
    bom: true,
    skip_empty_lines: true,
    trim: true,
    columns(header: string[]) {
      if (header.some((name) => !name) || new Set(header).size !== header.length) {
        throw new Error("Expected unique, nonempty CSV headers.");
      }
      return header;
    },
  }) as Record<string, string>[];
  if (!rows.length) throw new Error("Expected a labelled catalogue.");
  const ids = new Set<string>();
  const records = rows.map((row) => {
    if (!row.Event || ids.has(row.Event) || !row.Book || row.Currency !== "GBP")
      throw new Error("Expected unique event IDs, titles and GBP currency.");
    ids.add(row.Event);
    for (const key of ["InStock", "EditionMatch", "Actionable"])
      if (!["Yes", "No"].includes(row[key]))
        throw new Error("Missing binary label for " + row.Event + " / " + key);
    if (row.Critical !== undefined && !["Yes", "No"].includes(row.Critical)) {
      throw new Error("Expected Critical Yes or No for " + row.Event);
    }
    if (row.Critical === "Yes" && row.Actionable !== "Yes") {
      throw new Error("A critical opportunity must be actionable for " + row.Event);
    }
    return {
      supplierId: row.SupplierID,
      productId: row.ProductID,
      id: row.Event,
      title: row.Book,
      price: moneyInPence(row.Price),
      prior: moneyInPence(row.PriorGBP),
      alternative: moneyInPence(row.AlternativeGBP),
      stock: row.InStock === "Yes",
      edition: row.EditionMatch === "Yes",
      eligible: row.Actionable === "Yes",
      reason: row.ReviewReason,
      critical: row.Critical === "Yes",
    };
  });
  return {
    hash: createHash("sha256").update(csv).digest("hex"),
    records,
    criticalLabelled: Object.hasOwn(rows[0], "Critical"),
  };
}

export function replay(input: ReturnType<typeof readCatalogue>, ceiling = 2500, baseline = 3500) {
  const rows = input.records.map((row) => {
    const item: DataItem = {
      id: row.id,
      title: row.title,
      sourceId: "catalogue",
      sourceLabel: "Catalogue",
      observedAt: fixtureTime,
      data: { price: row.price },
    };
    function selects(limit: number) {
      return evaluateRule(item, {
        name: "Price ceiling",
        source: "catalogue",
        all: [{ field: "price", operator: "<=", value: limit }],
      });
    }
    return { ...row, selected: selects(ceiling), baseline: selects(baseline) };
  });
  function score(key: "selected" | "baseline") {
    const selected = rows.filter((r) => r[key]);
    const positives = rows.filter((r) => r.eligible);
    const found = selected.filter((r) => r.eligible).length;
    const missed = positives.filter((r) => !r[key]);
    return {
      reviews: selected.length,
      found,
      eligible: positives.length,
      missedIds: missed.map((r) => r.id),
      criticalMisses: missed.filter((r) => r.critical).length,
      criticalMissedIds: missed.filter((r) => r.critical).map((r) => r.id),
      precision: selected.length ? found / selected.length : null,
      recall: positives.length ? found / positives.length : null,
    };
  }
  return {
    fixtureHash: input.hash,
    clock: fixtureTime,
    ceilingPence: ceiling,
    baselinePence: baseline,
    baseline: score("baseline"),
    candidate: score("selected"),
    rows,
  };
}
