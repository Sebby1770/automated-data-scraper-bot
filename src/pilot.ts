import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { moneyInPence, readCatalogue, replay } from "./replay.js";

const count = z.number().int().nonnegative();
const positive = z.number().int().positive();
const aud = z
  .number()
  .nonnegative()
  .multipleOf(0.01)
  .max(Number.MAX_SAFE_INTEGER / 100);
const measured = z
  .object({
    reviewTimings: z
      .array(
        z
          .object({
            reviewer: z.string().trim().min(1),
            offers: positive,
            baselineMinutes: z.number().positive(),
            candidateMinutes: z.number().nonnegative(),
          })
          .strict(),
      )
      .min(1),
    intendedDeliveries: positive,
    acceptedWithinFiveMinutes: count,
    deliveryTimeouts: count,
    dueRuns: positive,
    freshRuns: count,
    injectedFaults: positive,
    undetectedFaults: count,
    costAUD: aud,
    spendCapAUD: aud.positive(),
    securityPassed: z.boolean(),
    recoveryPassed: z.boolean(),
  })
  .strict()
  .refine(
    (m) =>
      m.acceptedWithinFiveMinutes + m.deliveryTimeouts <= m.intendedDeliveries &&
      m.freshRuns <= m.dueRuns &&
      m.undetectedFaults <= m.injectedFaults,
    "Counts exceed denominators",
  );

export function wilson95(found: number, total: number) {
  if (!total) return null;
  const p = found / total;
  const z = 1.959963984540054;
  const center = p + z ** 2 / (2 * total);
  const radius = z * Math.sqrt((p * (1 - p) + z ** 2 / (4 * total)) / total);
  return [
    Math.max(0, (center - radius) / (1 + z ** 2 / total)),
    Math.min(1, (center + radius) / (1 + z ** 2 / total)),
  ];
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

type Rows = ReturnType<typeof replay>["rows"];
function groups(rows: Rows, key: "supplierId" | "productId") {
  const counts = new Map<
    string,
    { id: string; offers: number; eligible: number; selected: number; found: number }
  >();
  for (const row of rows) {
    const id = row[key];
    if (!id) continue;
    const group = counts.get(id) ?? { id, offers: 0, eligible: 0, selected: 0, found: 0 };
    group.offers++;
    if (row.eligible) group.eligible++;
    if (row.selected) group.selected++;
    if (row.eligible && row.selected) group.found++;
    counts.set(id, group);
  }
  return Array.from(counts.values());
}

export function scorePilot(input?: string, measures?: string, ceiling = "25", baselineLimit = "35") {
  const fixture = readCatalogue();
  const catalogue = input ? readCatalogue(input) : fixture;
  const synthetic = catalogue.hash === fixture.hash;
  if (
    !synthetic &&
    (!catalogue.criticalLabelled || catalogue.records.some((r) => !r.supplierId || !r.productId))
  ) {
    throw new Error("Each custom pilot row requires Critical (Yes or No), SupplierID and ProductID.");
  }
  const raw = measures ? readFileSync(measures, "utf8") : null;
  const m = raw === null ? null : measured.parse(JSON.parse(raw));
  const { baseline, candidate, fixtureHash, rows, ceilingPence, baselinePence } = replay(
    catalogue,
    moneyInPence(ceiling),
    moneyInPence(baselineLimit),
  );
  const suppliers = groups(rows, "supplierId");
  const products = groups(rows, "productId");
  const timing = m && {
    pairs: m.reviewTimings.length,
    reviewers: new Set(m.reviewTimings.map((t) => t.reviewer)).size,
    offersPerArm: m.reviewTimings.reduce((sum, t) => sum + t.offers, 0),
    baselineMinutesPer100: median(m.reviewTimings.map((t) => (100 * t.baselineMinutes) / t.offers)),
    candidateMinutesPer100: median(m.reviewTimings.map((t) => (100 * t.candidateMinutes) / t.offers)),
  };
  const spent = m ? Math.round(m.costAUD * 100) : 0;
  const cap = m ? Math.round(m.spendCapAUD * 100) : 0;
  const spendAlert = m && spent >= Math.ceil(0.8 * cap);
  const spendStop = m && spent >= cap;
  const gates = {
    effort: timing && timing.candidateMinutesPer100 <= 0.7 * timing.baselineMinutesPer100,
    recall:
      candidate.eligible >= 100 &&
      candidate.recall !== null &&
      candidate.recall >= 0.95 &&
      candidate.criticalMisses === 0,
    precision:
      baseline.precision !== null &&
      candidate.precision !== null &&
      candidate.precision - baseline.precision >= 0.1 - Number.EPSILON,
    delivery: m && m.intendedDeliveries >= 500 && m.acceptedWithinFiveMinutes / m.intendedDeliveries >= 0.99,
    coverage: m && m.freshRuns / m.dueRuns >= 0.99 && m.undetectedFaults === 0,
    security: m?.securityPassed ?? null,
    recovery: m?.recoveryPassed ?? null,
    spend: m && !spendStop,
  };
  const stopReasons = [
    ...(candidate.criticalMisses ? ["Critical miss"] : []),
    ...(spendStop ? ["Spend cap reached"] : []),
  ];
  return {
    synthetic,
    fixtureHash,
    measuresHash: raw === null ? null : createHash("sha256").update(raw).digest("hex"),
    baselinePence,
    ceilingPence,
    baseline,
    candidate,
    sample: {
      offers: rows.length,
      eligible: candidate.eligible,
      critical: synthetic ? null : rows.filter((row) => row.critical).length,
      suppliers: synthetic ? null : suppliers.length,
      products: synthetic ? null : products.length,
      repeatedProducts: synthetic ? null : products.filter((group) => group.offers > 1).length,
    },
    bySupplier: suppliers,
    byProduct: products,
    timing,
    measures: m,
    recallWilson95: wilson95(candidate.found, candidate.eligible),
    precisionWilson95: wilson95(candidate.found, candidate.reviews),
    deliveryWilson95: m && wilson95(m.acceptedWithinFiveMinutes, m.intendedDeliveries),
    coverageWilson95: m && wilson95(m.freshRuns, m.dueRuns),
    gates,
    spendAlert,
    spendStop,
    stopReasons,
    decision: spendStop
      ? "Pause at spend cap"
      : candidate.criticalMisses
        ? "Pause for a critical miss"
        : synthetic || !m || candidate.eligible < 100 || m.intendedDeliveries < 500
          ? "Insufficient pilot evidence"
          : Object.values(gates).every(Boolean)
            ? "Ready for sponsor review"
            : "Hold expansion",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: {
        input: { type: "string" },
        measures: { type: "string" },
        ceiling: { type: "string" },
        baseline: { type: "string" },
      },
    });
    const report = scorePilot(values.input, values.measures, values.ceiling, values.baseline);
    console.log(JSON.stringify(report, null, 2));
    if (report.stopReasons.length) process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid pilot evidence.");
    process.exitCode = 1;
  }
}
