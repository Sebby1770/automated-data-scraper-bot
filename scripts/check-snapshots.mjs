import process from "node:process";
import { parseArgs } from "node:util";
import { compareSnapshots, diffCsv } from "../docs/snapshot-model.js";
import { readSnapshot, singleLine } from "./local-input.mjs";

const help = `Compare two local CSV or JSON exports by a shared identifier.

  npm run --silent snapshots -- PREVIOUS CURRENT --key COLUMN [--json | --csv]
  npm run --silent snapshots -- docs/assets/catalogue-previous.csv docs/assets/catalogue-current.csv --key SKU

Use UTF-8 files up to 512 KiB each. JSON input must be an array of flat objects.
The default report lists counts and reasons. Use --json for a summary without
record values or --csv for the full comparison, including both sets of values.
Exit codes are 0 for pass, 1 for hold and 2 for invalid input.
`;

function run() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      key: { type: "string", multiple: true },
      json: { type: "boolean" },
      csv: { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return 0;
  }
  if (positionals.length !== 2) throw new Error("Supply the previous and current file paths in order.");
  if (values.key?.length !== 1 || !values.key[0].trim()) throw new Error("Supply one --key column.");
  if (values.json && values.csv) throw new Error("Choose either --json or --csv.");
  const key = values.key[0].trim();
  const before = readSnapshot(positionals[0], "Previous");
  const after = readSnapshot(positionals[1], "Current");
  const result = compareSnapshots(before, after, key);
  const { status, counts, reasons, fields } = result;
  const previousRows = before.rows.length;
  const currentRows = after.rows.length;
  if (values.csv) {
    process.stdout.write(diffCsv(result));
  } else if (values.json) {
    process.stdout.write(
      JSON.stringify({ status, key, previousRows, currentRows, counts, reasons, fields }, null, 2) + "\n",
    );
  } else {
    const lines = [
      status.toUpperCase() + " · " + previousRows + " → " + currentRows + " rows · key " + key,
      Object.entries(counts)
        .map(([name, n]) => n + " " + name)
        .join(" · "),
      ...reasons.map((reason) => "- " + reason),
    ];
    process.stdout.write(lines.map(singleLine).join("\n") + "\n");
  }
  return status === "pass" ? 0 : 1;
}

try {
  process.exitCode = run();
} catch (error) {
  process.stderr.write(singleLine(error.message) + "\nRun with --help for usage.\n");
  process.exitCode = 2;
}
