import process from "node:process";
import { parseArgs } from "node:util";
import { formatMoney } from "../docs/landed-cost.js";
import { MAX_SNAPSHOT_BYTES } from "../docs/snapshot-model.js";
import { mapSupply, parseSupplyTemplate } from "../docs/supply-mapping.js";
import { rankSupply, supplySummary } from "../docs/supply-model.js";
import { readSnapshot, readText, singleLine } from "./local-input.mjs";

const help = `Compare delivered supplier costs from one local CSV or flat JSON export.

  npm run --silent suppliers -- [options] suppliers.csv

  --as-of YYYY-MM-DD     Review date, inclusive (today in UTC)
  --quantity N           Units per product, from 1 to 10000 (10)
  --max-age N            Oldest eligible quote in days, from 0 to 365 (14)
  --mapping columns.json Version 1 column mapping from Supplier desk
  --json                 Aggregate results with amounts in integer minor units

Use local UTF-8 files up to 512 KiB each. Use a mapping for custom headers.
Exit codes are 0 for all clear, 1 for holds or exclusions and 2 for invalid input.
`;

function options() {
  const param = { type: "string", multiple: true };
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        "as-of": param,
        quantity: param,
        "max-age": param,
        mapping: param,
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
  function value(name) {
    const list = values[name];
    if (!list) return undefined;
    if (list.length !== 1 || !list[0].trim()) throw new Error("Supply one --" + name + " value.");
    return list[0];
  }
  function count(name, fallback) {
    const digits = value(name);
    if (digits === undefined) return fallback;
    if (!/^\d+$/.test(digits)) throw new Error("Use a whole number for --" + name + ".");
    return Number(digits);
  }
  return {
    file: positionals[0],
    mapping: value("mapping"),
    json: values.json,
    review: {
      asOf: value("as-of") ?? new Date().toISOString().slice(0, 10),
      quantity: count("quantity", 10),
      maxAge: count("max-age", 14),
    },
  };
}

function reportText(report) {
  const { asOf, quantity, maxAge, rows, products, excluded } = report;
  const lines = [
    `${asOf} · Quantity ${quantity} per product · Max age ${maxAge} ${maxAge === 1 ? "day" : "days"}`,
    `${rows} ${rows === 1 ? "row" : "rows"} · ${products} ${products === 1 ? "product" : "products"}`,
    `${report.switch} switch · ${report.keep} keep · ${report.held} held · ${excluded} excluded ${excluded === 1 ? "row" : "rows"}`,
  ];
  for (const { currency, count, baseline, planned, saving } of report.currencies) {
    const cost = (amount) => formatMoney(amount, currency);
    lines.push(
      `${currency} · ${count} compared · Current ${cost(baseline)} · Planned ${cost(planned)} · Estimated saving ${cost(saving)}`,
    );
  }
  return lines.join("\n");
}

function run() {
  const args = options();
  if (args.help) {
    process.stdout.write(help);
    return 0;
  }
  const template = args.mapping ? parseSupplyTemplate(readText(args.mapping, MAX_SNAPSHOT_BYTES)) : undefined;
  const rows = mapSupply(readSnapshot(args.file, "Supplier"), template);
  const { groups } = rankSupply(rows, args.review);
  // Keep identifiers, supplier names, and individual quote details out of logs.
  const report = { ...args.review, rows: rows.length, products: groups.length, ...supplySummary(groups) };
  process.stdout.write((args.json ? JSON.stringify(report, null, 2) : reportText(report)) + "\n");
  return report.held || report.excluded ? 1 : 0;
}

try {
  process.exitCode = run();
} catch (error) {
  process.stderr.write(singleLine(error.message) + "\nRun with --help for usage.\n");
  process.exitCode = 2;
}
