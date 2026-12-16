import { Buffer } from "node:buffer";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import process from "node:process";
import { parseArgs, stripVTControlCharacters, TextDecoder } from "node:util";
import { compareSnapshots, diffCsv, MAX_SNAPSHOT_BYTES, parseSnapshot } from "../docs/snapshot-model.js";

const help = `Compare two local CSV or JSON exports by a shared identifier.

  npm run --silent snapshots -- PREVIOUS CURRENT --key COLUMN [--json | --csv]
  npm run --silent snapshots -- docs/assets/catalogue-previous.csv docs/assets/catalogue-current.csv --key SKU

Use UTF-8 files up to 512 KiB each. JSON input must be an array of flat objects.
The default report lists counts and reasons. Use --json for a summary without
record values or --csv for the full comparison, including both sets of values.
Exit codes are 0 for pass, 1 for hold and 2 for invalid input.
`;

function readSnapshot(path, label) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile()) throw new Error("Choose a regular file.");
    if (file.size > MAX_SNAPSHOT_BYTES) throw new Error("Choose a file of 512 KiB or less.");
    // Limit the read itself, even if another process appends to this export.
    const bytes = Buffer.alloc(file.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    const end = fstatSync(fd);
    if (offset !== file.size || end.size !== file.size || end.mtimeMs !== file.mtimeMs)
      throw new Error("The file changed while being read. Retry after the export finishes.");
    return parseSnapshot(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw new Error(label + " snapshot · " + error.message, { cause: error });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Keep column names and paths from adding fake status lines to terminal logs.
function singleLine(text) {
  return stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
}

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
