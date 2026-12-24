import process from "node:process";
import { parseArgs } from "node:util";
import { parseDemand, readPlan } from "../docs/basket-input.js";
import { planBasket } from "../docs/basket-model.js";
import { basketReport } from "../docs/basket-export.js";
import { stressBasket } from "../docs/basket-stress.js";
import { stressReport } from "../docs/basket-brief.js";
import { formatMoney, parseMoney } from "../docs/landed-cost.js";
import { MAX_SNAPSHOT_BYTES } from "../docs/snapshot-model.js";
import { mapSupply, parseSupplyTemplate } from "../docs/supply-mapping.js";
import { readSnapshot, readText, singleLine } from "./local-input.mjs";

const help = `Replay a saved basket plan against a local CSV or flat JSON supplier export.

  npm run --silent basket -- --plan settings.json [options] quotes.csv

  --plan settings.json     Version 1 or 2 basket plan exported by the planner
  --mapping columns.json   Optional Supplier desk column mapping
  --demand order.csv       Replace quantities from SKU and Quantity columns
                           in CSV or JSON. Omitted products get zero units.
  --stress                 Test each selected supplier outage and up to
                           14 daily delays separately against the same plan
  --budget 5400.00         Optional delivered cost ceiling in plan currency
                           for --stress, with up to two decimal places
  --json                   Aggregate report with money in integer minor units

Use local UTF-8 files of up to 512 KiB each. No order is placed.
Exit codes are 0 for a complete base plan within any budget, 1 for an
incomplete or over-budget base plan and 2 for invalid input. Hypothetical
outages and delays do not affect the exit code.
`;

function options() {
  const path = { type: "string", multiple: true };
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        plan: path,
        mapping: path,
        demand: path,
        stress: { type: "boolean" },
        budget: { type: "string", multiple: true },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    throw new Error("Check the command options and their values.", { cause: error });
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new Error("Choose one supplier export.");
  let budget = null;
  if (values.budget) {
    if (!values.stress) throw new Error("--budget requires --stress.");
    budget = parseMoney(values.budget[0]);
    if (values.budget.length !== 1 || budget === null)
      throw new Error("Supply one nonnegative --budget with up to two decimal places.");
  }
  function file(name) {
    const paths = values[name];
    if (!paths && name !== "plan") return undefined;
    if (paths?.length !== 1 || !paths[0].trim()) throw new Error("Supply one --" + name + " file.");
    return paths[0];
  }
  return {
    plan: file("plan"),
    mapping: file("mapping"),
    demand: file("demand"),
    quotes: positionals[0],
    stress: values.stress,
    budget,
    json: values.json,
  };
}

function reportText(report) {
  const { asOf, currency, limit, requested, held, excluded, ignored, plan, base, saving } = report;
  const cost = (amount) => formatMoney(amount, currency);
  const lines = [
    `${asOf} · ${currency} · Supplier limit ${limit}`,
    `${requested} requested · ${held} held · ${excluded} excluded · ${ignored} outside this currency`,
  ];
  if (report.unavailable) lines.push(`Unavailable suppliers · ${report.unavailable}`);
  if (plan) {
    lines.push(
      `${report.switched} switch · ${report.kept} keep · ${plan.suppliers} suppliers`,
      `Goods ${cost(plan.goods)} · Delivery ${cost(plan.freight)}`,
      `Current ${cost(base.total)} · Planned ${cost(plan.total)} · Estimated saving ${cost(saving)}`,
    );
  } else {
    lines.push(base ? "No feasible plan with these suppliers and limit." : "No eligible products requested.");
  }
  return lines.join("\n");
}

function stressText(report) {
  const { asOf, currency, limit, requested, budget, base, outages, delays } = report;
  const cost = (amount) => formatMoney(amount, currency);
  const lines = [
    `${asOf} · ${currency} · Supplier limit ${limit} · ${base.unavailable} unavailable`,
    `${requested} requested · ${base.held} held · ${base.uncovered} uncovered`,
    base.complete ? `Base plan ${cost(base.total)}` : "Base plan incomplete",
  ];
  if (budget !== null) {
    const status = base.complete ? (base.overBudget ? "over budget" : "within budget") : "unpriced";
    lines.push(`Budget ${cost(budget)} · ${status}`);
  }
  function counts(label, rows) {
    const incomplete = rows.filter((r) => !r.complete).length;
    const increases = rows.filter((r) => r.delta > 0).map((r) => r.delta);
    const parts = [label + " · " + rows.length + " tested", incomplete + " incomplete"];
    if (base.complete) parts.push(increases.length + (increases.length === 1 ? " costs more" : " cost more"));
    if (budget !== null) parts.push(rows.filter((r) => r.overBudget).length + " over budget");
    if (increases.length) parts.push("largest increase " + cost(Math.max(...increases)));
    lines.push(parts.join(" · "));
  }
  counts("Single supplier outages", outages);
  if (report.outageBudget !== null)
    lines.push("Budget to cover any one tested outage · " + cost(report.outageBudget));
  counts("Daily delays", delays);
  const firstGap = delays.find((row) => !row.complete);
  if (firstGap && base.complete) lines.push("First incomplete delay · " + firstGap.asOf);
  return lines.join("\n");
}

function run() {
  const args = options();
  if (args.help) {
    process.stdout.write(help);
    return 0;
  }
  const read = (path) => readText(path, MAX_SNAPSHOT_BYTES);
  const settings = readPlan(read(args.plan));
  const mapping = args.mapping ? parseSupplyTemplate(read(args.mapping)) : undefined;
  const rows = mapSupply(readSnapshot(args.quotes, "Supplier"), mapping);
  if (args.demand) {
    // Let the same engine select in-scope SKUs as in the browser, without
    // allowing overrides from the previous demand to change that selection.
    const { items } = planBasket(rows, { ...settings, quantities: [] });
    settings.quantities = parseDemand(
      read(args.demand),
      items.map((item) => item.sku),
    );
  }
  if (args.stress) {
    const report = stressReport(stressBasket(rows, settings), args.budget);
    process.stdout.write((args.json ? JSON.stringify(report, null, 2) : stressText(report)) + "\n");
    return !report.base.complete || report.base.overBudget ? 1 : 0;
  }
  const report = basketReport(planBasket(rows, settings), settings);
  process.stdout.write((args.json ? JSON.stringify(report, null, 2) : reportText(report)) + "\n");
  return report.held || !report.plan ? 1 : 0;
}

try {
  process.exitCode = run();
} catch (error) {
  process.stderr.write(singleLine(error.message) + "\nRun with --help for usage.\n");
  process.exitCode = 2;
}
