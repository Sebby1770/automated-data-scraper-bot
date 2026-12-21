import { assessQuality } from "./quality.js";

export const initialLimits = { minItems: 5, maxDropPercent: 30, min: 1, max: 100 };
export const demo = { source: "retail-demo-books", key: "title", metric: "price" };

export function exampleSeries(corrected = false) {
  const volumes = [16, 18, 17, 19, 20, 9, 12, 18, 19, 21, 20, 22];
  if (corrected) volumes[5] = volumes[6] = 20;
  return volumes.map((count, i) => {
    const items = Array.from({ length: count }, (_, j) => {
      const title = "Volume " + (j + 1);
      return { id: title, data: { title, price: 12 + ((i * 5 + j * 3) % 54) } };
    });
    if (!corrected && i === 2) items[3].data.price = 350;
    if (!corrected && i === 8) items[4] = { ...items[0] };
    return { name: "Catalogue " + String(i + 1).padStart(2, "0"), items };
  });
}

function checkedName(name) {
  return (
    typeof name === "string" &&
    /^[a-zA-Z_][\w-]{0,79}$/.test(name) &&
    !["__proto__", "prototype", "constructor"].includes(name)
  );
}
export function validField(name) {
  return checkedName(name);
}

function bound(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return null;
  return Number.isFinite(Number(raw)) ? Number(raw) : null;
}
export function contractFor(mapping, limits) {
  const { key, metric, source } = mapping;
  if (!checkedName(source))
    throw new Error(
      "Start the source ID with a letter or underscore. Use up to 80 letters, digits, underscores or hyphens.",
    );
  if (!checkedName(key) || (metric && (!checkedName(metric) || metric === key)))
    throw new Error("Choose distinct, named fields for the identifier and numeric check.");
  const minItems = bound(limits.minItems),
    maxDropPercent = bound(limits.maxDropPercent);
  if (!Number.isInteger(minItems) || minItems < 1 || minItems > 2000)
    throw new Error("Minimum rows must be a whole number from 1 to 2,000.");
  if (!Number.isInteger(maxDropPercent) || maxDropPercent < 1 || maxDropPercent > 100)
    throw new Error("Set the drop threshold between 1% and 100%.");
  const contract = { minItems, maxDropPercent, requiredFields: [key] };
  if (metric) {
    const min = bound(limits.min),
      max = bound(limits.max);
    if (min === null || max === null || min > max)
      throw new Error("Enter both numeric bounds. The minimum must be at or below the maximum.");
    contract.numericRanges = { [metric]: { min, max } };
  }
  return contract;
}

// Only the chosen columns are needed for evaluating local snapshots. Missing
// columns must surface as failed checks instead of silently skipping a file.
export function mapSnapshots(files, mapping) {
  if (files.length < 2 || files.length > 12) throw new Error("Choose between 2 and 12 files.");
  return files.map((file) => mapSnapshot(file, mapping));
}
export function mapSnapshot({ name, snapshot }, { key, metric }) {
  const k = snapshot.columns.indexOf(key),
    v = snapshot.columns.indexOf(metric);
  const items = snapshot.rows.map((row) => {
    const id = (row[k] ?? "").trim();
    const data = { [key]: id };
    if (metric) data[metric] = bound(row[v]);
    return { id, data };
  });
  return { name, items };
}
export function replay(series, contract) {
  let previous;
  return series.map(({ name, items }, i) => {
    const quality = assessQuality(items, contract, previous?.count);
    const entry = { name, run: i + 1, count: items.length, baselineRun: previous?.run ?? null, quality };
    if (quality.status === "pass") previous = entry;
    return entry;
  });
}

// Emit only the settings block. JSON quoted strings are valid YAML scalars.
// No imported values or file names are included.
export function settingsYaml(source, contract) {
  if (!checkedName(source)) throw new Error("Choose a valid source ID.");
  const lines = ["settings:", "  sourceContracts:", "    " + JSON.stringify(source) + ":"];
  for (const [key, value] of Object.entries(contract)) {
    if (key === "numericRanges") {
      lines.push("      numericRanges:");
      for (const [field, range] of Object.entries(value)) {
        lines.push("        " + JSON.stringify(field) + ":");
        for (const [limit, n] of Object.entries(range))
          lines.push("          " + limit + ": " + JSON.stringify(n));
      }
    } else lines.push("      " + key + ": " + JSON.stringify(value));
  }
  return lines.join("\n") + "\n";
}
export function auditSummary(series, source, contract, isSample) {
  return {
    version: 1,
    input: isSample ? "synthetic" : "local",
    source,
    contract,
    runs: series.map(({ run, count, baselineRun, quality }) => ({ run, count, baselineRun, quality })),
  };
}
