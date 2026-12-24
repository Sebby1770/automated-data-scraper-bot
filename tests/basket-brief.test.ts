import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import { describe, expect, it } from "vitest";
import { stressCsv, stressReport } from "../docs/basket-brief.js";
import { writePlan } from "../docs/basket-input.js";
import { stressBasket } from "../docs/basket-stress.js";

const settings = {
  asOf: "2026-06-15",
  maxAge: 14,
  currency: "GBP",
  limit: 3,
  quantity: 1,
  quantities: [{ sku: "private-sku", quantity: 2 }],
  fees: [{ supplier: "private-current", amount: 0 }],
  unavailable: ["private-paused"],
};
const current = {
  sku: "private-sku",
  title: "private-name",
  variant: "private-size",
  supplier: "private-current",
  role: "current",
  currency: "GBP",
  price: "11.01",
  pack: "1",
  stock: "4",
  freight: "3.50",
  observed: "2026-06-15",
  expires: "2026-06-16",
};
const offer = {
  ...current,
  role: "offer",
  supplier: '\u200b=private-"seller",1',
  freight: "0.01",
  price: "10.00",
};
const rows = [
  current,
  offer,
  { ...offer, supplier: "private-paused", price: "0" },
  { ...offer, supplier: "private-new", observed: "2026-06-16", price: "9.59" },
];

describe("Basket stress briefing", () => {
  it("omits private fields, applies an inclusive budget and suppresses incomplete costs", () => {
    const stress = stressBasket(rows, settings);
    const report = stressReport(stress, 2001);
    expect(JSON.stringify(report)).not.toMatch(/private-|supplier|sku|fees|settings|changes|result/i);
    expect(report).toMatchObject({
      currency: "GBP",
      moneyUnit: "minor",
      budget: 2001,
      outageBudget: 2202,
      requested: 1,
      base: { complete: true, unavailable: 1, total: 2001, delta: 0, overBudget: false },
      outages: [{ outage: 1, unavailable: 2, total: 2202, delta: 201, overBudget: true, changed: 1 }],
    });
    expect(report.delays[0]).toMatchObject({ days: 1, total: 1919, delta: -82, overBudget: false });
    expect(report.delays[1]).toMatchObject({
      days: 2,
      complete: false,
      held: 1,
      total: null,
      delta: null,
      overBudget: null,
    });
    expect(stressReport(stress).base.overBudget).toBeNull();
    expect(stressReport(stress, 0).base.overBudget).toBe(true);
  });

  it("does not suggest a contingency budget if an outage would leave a product uncovered", () => {
    const single = stressBasket([current], { ...settings, unavailable: [] });
    expect(single.base.complete).toBe(true);
    expect(stressReport(single).outageBudget).toBeNull();
    const empty = stressBasket(rows, { ...settings, quantities: [{ sku: current.sku, quantity: 0 }] });
    expect(stressReport(empty).outageBudget).toBeNull();
  });

  it("exports a private outage label safely and preserves numeric deltas in decimal currency", () => {
    const csv = stressCsv(stressBasket(rows, settings), 2001);
    const records = parse(csv, { columns: true });
    expect(records).toHaveLength(16);
    expect(records[0]).toMatchObject({
      Scenario: "Base",
      Total: "20.01",
      Budget: "20.01",
      OverBudget: "false",
    });
    expect(records[1]).toMatchObject({
      Scenario: "Outage",
      NewlyUnavailableSupplier: "'" + offer.supplier,
      Total: "22.02",
      Delta: "2.01",
      OverBudget: "true",
    });
    expect(records[2]).toMatchObject({ Scenario: "Delay", DelayDays: "1", Total: "19.19", Delta: "-0.82" });
    expect(records[3]).toMatchObject({ Complete: "false", Total: "", Delta: "", Held: "1", OverBudget: "" });
    expect(csv).not.toMatch(/private-(sku|name|size|current|paused|new)/);
  });

  it("rejects negative, fractional and imprecise minor-unit budgets", () => {
    const stress = stressBasket(rows, settings);
    for (const budget of [-1, 3.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => stressReport(stress, budget)).toThrow(/budget/);
      expect(() => stressCsv(stress, budget)).toThrow(/budget/);
    }
  });
});

const script = fileURLToPath(new URL("../scripts/check-basket.mjs", import.meta.url));
function run(args: string[], demand?: string) {
  const dir = mkdtempSync(join(tmpdir(), "private-stress-"));
  try {
    const plan = join(dir, "plan.json");
    const quotes = join(dir, "quotes.json");
    writeFileSync(plan, writePlan(settings));
    writeFileSync(quotes, JSON.stringify(rows));
    if (demand) {
      const path = join(dir, "demand.csv");
      writeFileSync(path, demand);
      args = [...args, "--demand", path];
    }
    const result = spawnSync(process.execPath, [script, "--plan", plan, ...args, quotes], {
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.error).toBeUndefined();
    expect(result.stdout + result.stderr).not.toContain("private-");
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Offline basket stress CLI", () => {
  it("matches the browser report and bases the exit status on the original order", () => {
    const result = run(["--stress", "--budget", "20.01", "--json"]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(stressReport(stressBasket(rows, settings), 2001));
    const over = run(["--stress", "--budget", "20"]);
    expect(over.status, over.stderr).toBe(1);
    expect(over.stdout).toContain("Budget £20.00 · over budget");
    expect(over.stdout).toContain("1 tested · 0 incomplete · 1 costs more · 1 over budget");
    expect(over.stdout).toContain("First incomplete delay · 2026-06-17");
  });

  it("reports a held base without publishing a partial spend", () => {
    const { status, stderr, stdout } = run(
      ["--stress", "--budget", "0", "--json"],
      "SKU,Quantity\nprivate-sku,5",
    );
    expect(status, stderr).toBe(1);
    expect(JSON.parse(stdout).base).toMatchObject({
      complete: false,
      held: 1,
      total: null,
      delta: null,
      overBudget: null,
    });
  });

  it.each([
    ["--budget", "21"],
    ["--stress", "--budget", "private-invalid"],
    ["--stress", "--budget", "21.016"],
    ["--stress", "--budget=21", "--budget=20"],
  ])("rejects invalid budget options %s %s", (...args) => {
    const result = run(args);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--budget");
    expect(result.stdout).toBe("");
  });
});
