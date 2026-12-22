import process from "node:process";
import { parseArgs } from "node:util";
import { parseDemand, readPlan } from "../docs/basket-input.js";
import { planBasket } from "../docs/basket-model.js";
import { basketReport } from "../docs/basket-export.js";
import { formatMoney } from "../docs/landed-cost.js";
import { MAX_SNAPSHOT_BYTES } from "../docs/snapshot-model.js";
import { mapSupply, parseSupplyTemplate } from "../docs/supply-mapping.js";
import { readSnapshot, readText, singleLine } from "./local-input.mjs";

const help = `Replay a saved basket plan against a local CSV or flat JSON supplier export.

  npm run --silent basket -- --plan settings.json [options] quotes.csv

  --plan settings.json     Version 1 basket plan exported by the planner
  --mapping columns.json   Optional Supplier desk column mapping
  --demand order.csv       Replace quantities from SKU and Quantity columns
                           in CSV or JSON. Omitted products get zero units.
  --json                   Aggregate report with money in integer minor units

Use local UTF-8 files of up to 512 KiB each. No order is placed.
Exit codes are 0 for a complete plan, 1 for held products or no feasible
order and 2 for invalid input.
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
  if (plan) {
    lines.push(
      `${report.switched} switch · ${report.kept} keep · ${plan.suppliers} suppliers`,
      `Goods ${cost(plan.goods)} · Delivery ${cost(plan.freight)}`,
      `Current ${cost(base.total)} · Planned ${cost(plan.total)} · Estimated saving ${cost(saving)}`,
    );
  } else {
    lines.push(base ? "No feasible plan under this supplier limit." : "No eligible products requested.");
  }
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
