import { isDeepStrictEqual, parseArgs } from "node:util";
import { isAlias, isPair, isScalar, parseDocument, visit } from "yaml";
import { auditSummary, contractFor, mapSnapshots, replay } from "../docs/gate-model.js";
import { readSnapshot, readText, singleLine } from "./local-input.mjs";

const help = `Replay saved CSV or flat JSON exports in the order supplied.

  npm run --silent gates -- --settings checks.yml --key SKU [--source ID] [--metric Price] [--json] first.csv second.json

Use a Quality Gates settings fragment (up to 64 KiB) and 2–12 local UTF-8 files
(up to 512 KiB each). Specify --source for multiple contracts. The optional
--metric must agree with the contract. Each run uses the last pass as baseline.
Use --json for the browser's audit summary without paths or record values.
Exit codes are 0 for all pass, 1 for any hold and 2 for invalid input.
`;

function options(argv) {
  const param = { type: "string", multiple: true };
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        json: { type: "boolean" },
        settings: param,
        key: param,
        metric: param,
        source: param,
      },
    });
  } catch (error) {
    throw new Error("Check the command options and their values.", { cause: error });
  }
  const { values, positionals: paths } = parsed;
  if (values.help) return { help: true };
  if (paths.length < 2 || paths.length > 12) throw new Error("Supply 2 to 12 snapshots in order.");
  const args = { paths, json: values.json };
  for (const name of ["settings", "key", "metric", "source"]) {
    const value = values[name];
    if (!value && (name === "metric" || name === "source")) continue;
    if (value?.length !== 1 || !value[0].trim()) throw new Error("Supply one --" + name + " value.");
    args[name] = value[0];
  }
  return args;
}

function readSettings(path) {
  let text;
  try {
    text = readText(path, 64 * 1024);
  } catch (error) {
    throw new Error("Settings · " + error.message, { cause: error });
  }
  try {
    const doc = parseDocument(text, { prettyErrors: false, resolveKnownTags: false, schema: "core" });
    if (doc.errors.length || doc.warnings.length || doc.directives.yaml.version !== "1.2") {
      throw new Error("Invalid YAML.");
    }
    visit(doc, (_, node, parents) => {
      if (
        node?.anchor ||
        node?.tag ||
        isAlias(node) ||
        parents.length > 20 ||
        (isPair(node) && (!isScalar(node.key) || typeof node.key.value !== "string"))
      ) {
        throw new Error("Unsupported YAML feature.");
      }
    });
    return doc.toJS({ maxAliasCount: 0 });
  } catch (error) {
    // Parser diagnostics can quote arbitrary file contents.
    throw new Error("Supply one YAML 1.2 settings document without duplicate keys, aliases, anchors or tags.", {
      cause: error,
    });
  }
}

function checkedContract(source, entry) {
  const key = entry?.requiredFields?.[0];
  const [metric = ""] = Object.keys(entry?.numericRanges ?? {});
  const range = entry?.numericRanges?.[metric];
  return contractFor(
    { source, key, metric },
    {
      minItems: entry?.minItems,
      maxDropPercent: entry?.maxDropPercent,
      min: range?.min,
      max: range?.max,
    },
  );
}

function selectContract(args) {
  const input = readSettings(args.settings);
  const contracts = input?.settings?.sourceContracts;
  if (!contracts || typeof contracts !== "object" || Array.isArray(contracts) || !Object.keys(contracts).length)
    throw new Error("Supply a Quality Gates fragment with settings.sourceContracts.");

  // Reconstruct every contract with the browser's validator. Exact comparison
  // prevents e.g. dropping a second required field or coercing quoted numbers.
  const expected = Object.fromEntries(
    Object.entries(contracts).map(([source, entry]) => [source, checkedContract(source, entry)]),
  );
  if (!isDeepStrictEqual(input, { settings: { sourceContracts: expected } }))
    throw new Error("Use only Quality Gates settings with numeric limits, one key and at most one numeric field.");

  const sources = Object.keys(expected);
  if (!args.source && sources.length > 1) throw new Error("Choose one contract with --source.");
  const source = args.source ?? sources[0];
  if (!Object.hasOwn(expected, source)) throw new Error("No contract matches --source.");
  const contract = expected[source];
  const [key] = contract.requiredFields;
  const [metric = ""] = Object.keys(contract.numericRanges ?? {});
  if (args.key !== key) throw new Error("--key must match the required field.");
  if (args.metric !== undefined && args.metric !== metric)
    throw new Error("--metric must match the numeric field.");
  return { mapping: { source, key, metric }, contract };
}

function reportText({ source, runs }, held) {
  const lines = [source + " · " + (runs.length - held) + " passed · " + held + " held"];
  for (const { run, count, baselineRun, quality } of runs) {
    const baseline = baselineRun ? "baseline run " + baselineRun : "no baseline";
    const rows = count === 1 ? "1 row" : count + " rows";
    lines.push(["Run " + run, quality.status.toUpperCase(), rows, baseline].join(" · "));
    for (const check of quality.checks) {
      if (check.status !== "hold") continue;
      const impact = check.affected ? " (" + check.affected + " affected)" : "";
      lines.push("  - " + check.message + impact);
    }
  }
  return lines.map(singleLine).join("\n");
}

function run(args) {
  if (args.help) return { stdout: help, stderr: "", status: 0 };
  const { mapping, contract } = selectContract(args);
  const files = args.paths.map((path, i) => {
    const name = "Run " + (i + 1);
    const snapshot = readSnapshot(path, name);
    if (!i && [mapping.key, mapping.metric].some((field) => field && !snapshot.columns.includes(field)))
      throw new Error("The first snapshot must include every mapped column.");
    return { name, snapshot };
  });
  const runs = replay(mapSnapshots(files, mapping), contract);
  const report = auditSummary(runs, mapping.source, contract, false);
  const held = runs.filter(({ quality }) => quality.status === "hold").length;
  const stdout = (args.json ? JSON.stringify(report, null, 2) : reportText(report, held)) + "\n";
  return { stdout, stderr: "", status: held ? 1 : 0 };
}

export function gateCommand(argv) {
  try {
    return run(options(argv));
  } catch (error) {
    return { stdout: "", stderr: singleLine(error.message) + "\nRun with --help for usage.\n", status: 2 };
  }
}
