import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scorePilot, wilson95 } from "../src/pilot.js";

const fixtures: string[] = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function example(overrides = {}, change = (s: string) => s) {
  const dir = mkdtempSync(join(tmpdir(), "pilot-score-"));
  fixtures.push(dir);
  const csv = join(dir, "holdout.csv");
  const measures = join(dir, "measures.json");
  const rows = ["Book,Price,Currency,Event,PriorGBP,AlternativeGBP,InStock,EditionMatch,Actionable,ReviewReason,Critical,SupplierID,ProductID"];
  for (let i = 0; i < 200; i++) {
    const positive = i < 100;
    rows.push(["Offer", positive ? "20" : "30", "GBP", "E" + i, "40", "25", "Yes", "Yes",
      positive ? "Yes" : "No", "Buyer", i === 0 ? "Yes" : "No", "S" + i % 4, "P" + i % 150].join(","));
  }
  writeFileSync(csv, change(rows.join("\n")));
  writeFileSync(measures, JSON.stringify({
    reviewTimings: [{ reviewer: "A", offers: 100, baselineMinutes: 10, candidateMinutes: 7 },
      { reviewer: "B", offers: 50, baselineMinutes: 10, candidateMinutes: 5 }],
    intendedDeliveries: 500, acceptedWithinFiveMinutes: 495, deliveryTimeouts: 5,
    dueRuns: 100, freshRuns: 99, injectedFaults: 5, undetectedFaults: 0, costAUD: 80, spendCapAUD: 100,
    securityPassed: true, recoveryPassed: true, ...overrides
  }));
  return [csv, measures] as const;
}

describe("holdout scorecard", () => {
  it("keeps the demo inconclusive and reports uncertainty for small samples", () => {
    const score = scorePilot();
    expect(score.decision).toBe("Insufficient pilot evidence");
    expect(score.recallWilson95?.[0]).toBeCloseTo(.7575, 4);
    expect(wilson95(0, 0)).toBeNull();
    expect(scorePilot(undefined, undefined, "20").candidate.missedIds).toEqual(["E001", "E003", "E006"]);
  });

  it("audits group sizes, timing denominators, approved gates and the exact 80% warning", () => {
    const score = scorePilot(...example());
    expect(score.decision).toBe("Ready for sponsor review");
    expect(score.spendAlert).toBe(true);
    expect(score.spendStop).toBe(false);
    expect(score.sample).toEqual({ offers: 200, eligible: 100, critical: 1, suppliers: 4, products: 150, repeatedProducts: 50 });
    expect(score.bySupplier[0]).toMatchObject({ id: "S0", offers: 50, found: 25 });
    expect(score.timing).toMatchObject({ reviewers: 2, pairs: 2, offersPerArm: 150, baselineMinutesPer100: 15, candidateMinutesPer100: 8.5 });
    expect(score.measuresHash).toHaveLength(64);
  });

  it("holds expansion when quality gates fail and distinguishes inadequate samples", () => {
    const score = scorePilot(...example({ recoveryPassed: false, undetectedFaults: 1, costAUD: 79.99 }));
    expect(score.decision).toBe("Hold expansion");
    expect(score.gates.coverage).toBe(false);
    expect(score.spendAlert).toBe(false);
    expect(scorePilot(...example({ intendedDeliveries: 499, acceptedWithinFiveMinutes: 494 })).decision).toBe("Insufficient pilot evidence");
    expect(() => scorePilot(...example({ deliveryTimeouts: 6 }))).toThrow(/denominators/);
  });

  it("rejects missing, conflicting and ambiguous critical labels and group IDs", () => {
    for (const edit of [
      (s: string) => s.replace("Critical", "Optional"), (s: string) => s.replace(",Yes,S0", ",Maybe,S0"),
      (s: string) => s.replace("Yes,Buyer,Yes", "No,Buyer,Yes"), (s: string) => s.replace(",S0,P0", ",,P0"),
      (s: string) => s.replace("ProductID", "Critical")
    ]) expect(() => scorePilot(...example({}, edit))).toThrow();
  });

  it("reports both stop conditions and exits nonzero at the spend cap", () => {
    const [csv, measures] = example({ costAUD: 100 }, s => s.replace("20,GBP,E0", "26,GBP,E0"));
    const cli = spawnSync(process.execPath, ["--import", "tsx", "src/pilot.ts", "--input", csv, "--measures", measures], { encoding: "utf8" });
    expect(cli.status).toBe(2);
    const score = JSON.parse(cli.stdout);
    expect(score.stopReasons).toEqual(["Critical miss", "Spend cap reached"]);
    expect(score.candidate.criticalMissedIds).toEqual(["E0"]);
    expect(score.gates.spend).toBe(false);
  });
});
