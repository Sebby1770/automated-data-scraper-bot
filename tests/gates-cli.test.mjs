import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { auditSummary, contractFor, mapSnapshots, replay, settingsYaml } from "../docs/gate-model.js";
import { parseSnapshot } from "../docs/snapshot-model.js";
import { gateCommand } from "../scripts/gate-command.mjs";

const cli = fileURLToPath(new URL("../scripts/check-gates.mjs", import.meta.url));
const mapping = { source: "catalogue", key: "SKU", metric: "Price" };
const limits = { minItems: 1, maxDropPercent: 25, min: 1, max: 100 };
const contract = contractFor(mapping, limits);
const yaml = settingsYaml(mapping.source, contract);
const csv = "SKU,Price\nprivate-a,1\nprivate-b,2\nprivate-c,3\nprivate-d,100\n";
let folder;

function file(name, text) {
  folder ??= mkdtempSync(join(tmpdir(), "gates-cli-"));
  const path = join(folder, "sensitive-" + name);
  writeFileSync(path, text);
  return path;
}

afterEach(() => {
  if (folder) rmSync(folder, { force: true, recursive: true });
  folder = undefined;
});

function run(...args) {
  const result = gateCommand(args);
  expect(result.stdout + result.stderr).not.toMatch(/private-|sensitive-|gates-cli-/i);
  return result;
}

function invalid(...args) {
  const result = run(...args);
  expect(result.status, result.stderr).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("--help");
  return result.stderr;
}

function fixtures(settings = yaml) {
  const exportPath = file("good.csv", csv);
  return ["--settings", file("checks.yml", settings), "--key", "SKU", exportPath, exportPath];
}

it.each([0, 1, 2])("returns exit code %i and the expected output from the real CLI", (code) => {
  const args = fixtures();
  if (code === 1) args[5] = file("held.csv", "SKU,Price\nprivate-a,999\n");
  if (code === 2) args.pop();
  const expected = run(...args);
  const actual = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 5000 });
  expect(actual.error).toBeUndefined();
  expect(actual.status).toBe(code);
  expect(actual.stdout).toBe(expected.stdout);
  expect(actual.stderr).toBe(expected.stderr);
});

it("matches the browser audit exactly, preserving supplied order and skipping held baselines", () => {
  const inputs = [
    csv,
    '[{"SKU":"private-z","Price":1},{"SKU":"private-y","Price":2}]',
    csv.replace("private-a,1\n", ""),
    csv,
  ];
  const files = inputs.map((text, i) => file(String(4 - i) + (i === 1 ? ".json" : ".csv"), text));
  const result = run("--settings", file("checks.yml", yaml), "--key", "SKU", "--json", ...files);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toBe("");
  const snapshots = inputs.map((text, i) => ({ name: files[i], snapshot: parseSnapshot(text) }));
  const expected = replay(mapSnapshots(snapshots, mapping), contract);
  const report = JSON.parse(result.stdout);
  expect(report).toEqual(auditSummary(expected, mapping.source, contract, false));
  expect(report.runs.map((item) => item.baselineRun)).toEqual([null, 1, 1, 1]);
  expect(report.runs.map((item) => item.quality.status)).toEqual(["pass", "hold", "hold", "pass"]);
});

it("explains holds for duplicate IDs, blank keys, missing columns and invalid metrics", () => {
  const args = fixtures();
  const duplicate = file("dup.csv", "SKU,Price\nprivate-b,402\nprivate-b,3\n,abc\n");
  const missing = file("missing.json", '[{"Other":"private-value"}]');
  const result = run(...args, duplicate, missing, "--metric=Price");
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain("2 passed · 2 held");
  expect(result.stdout).toContain("Run 3 · HOLD · 3 rows · baseline run 2");
  expect(result.stdout).toContain("Duplicate item identifiers");
  expect(result.stdout).toContain("Missing required field");
  expect(result.stdout).toContain("out-of-range Price");
  expect(result.stdout).toContain("2 affected");
  expect(result.stdout).toContain("Row count fell");
  expect(result.stdout).not.toContain("402");
  expect(invalid(...args.slice(0, 4), missing, args[4])).toContain("first snapshot");
});

it("requires a source for multiple contracts and supports a key-only contract", () => {
  const noRange = contractFor({ ...mapping, metric: "" }, limits);
  const settings = JSON.stringify({ settings: { sourceContracts: { catalogue: contract, books: noRange } } });
  const args = fixtures(settings);
  expect(invalid(...args)).toContain("--source");
  const keyOnly = file("books.csv", "SKU\nprivate-book\n");
  const selected = [...args.slice(0, 4), "--source", "books", ...Array(12).fill(keyOnly)];
  const result = run(...selected);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("books · 12 passed · 0 held");
  expect(result.stdout).toContain("Run 12 · PASS");
  expect(invalid(...selected, "--metric=Price")).toContain("--metric");
});

it("rejects missing, ambiguous and conflicting arguments before producing a report", () => {
  const help = run("--help");
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("--settings");
  const args = fixtures();
  for (const invalidArgs of [
    args.slice(2),
    args.slice(0, 5),
    [...args, ...Array(11).fill(args[4])],
    [...args.slice(0, 2), ...args.slice(4)],
    [...args, "--source=missing"],
    [...args, "--metric=Price", "--metric=Price"],
    [...args, "--key", "SKU"],
    [...args, "--metric=Cost"],
    [...args, "--source=constructor"],
    [...args.slice(0, 2), "--key=sku", ...args.slice(4)],
    [...args, "--unsupported"],
  ]) {
    invalid(...invalidArgs);
  }
});

it("rejects incompatible settings without discarding unsupported checks or exposing YAML values", () => {
  for (const settings of [
    yaml + "    cousin: {}\n",
    yaml + "  other: private-token\n",
    yaml + "      maxAgeMinutes: 5\n",
    yaml + "          unexpected: 8\n",
    yaml + "        Other: {min: 1, max: 100}\n",
    yaml.replace('["SKU"]', '["SKU","Title"]'),
    yaml.replace('"Price"', '"SKU"'),
    yaml.replace('"Price"', '"constructor"'),
    yaml.replace('"catalogue"', '"__proto__"'),
    yaml.replace("minItems: 1", 'minItems: "1"'),
    yaml.replace("minItems: 1", "minItems: 2001"),
    yaml.replace("maxDropPercent: 25", "maxDropPercent: 0"),
    yaml.replace("min: 1", "min: 101"),
    yaml.replace("max: 100", "max: .inf"),
    yaml.replace("max: 100", ""),
  ]) invalid(...fixtures(settings));
});

it("rejects aliases, anchors, tags, duplicate keys, invalid syntax and additional YAML documents", () => {
  for (const settings of [
    yaml.replace("min: 1", "min: &limit 1").replace("max: 100", "max: *limit"),
    yaml.replace("min: 1", "min: &limit 1"),
    yaml.replace("min: 1", "min: !!int 1"),
    yaml.replace("min: 1", "min: !private-tag 1"),
    yaml + "          max: 101\n",
    yaml + "---\n" + yaml,
    "settings: [private-token",
    "%YAML 1.1\n---\n" + yaml,
  ]) invalid(...fixtures(settings));
});

it("bounds local settings and snapshots and keeps paths out of file errors", () => {
  const maxSettings = yaml.padEnd(64 * 1024);
  const ok = run(...fixtures(maxSettings), "--source=catalogue", "--metric=Price", "--json");
  expect(ok.status, ok.stderr).toBe(0);
  expect(JSON.parse(ok.stdout).runs).toHaveLength(2);
  expect(invalid(...fixtures(maxSettings + " "))).toContain("64 KiB");
  const args = fixtures().slice(0, 5);
  for (const path of [
    folder,
    join(folder, "sensitive-missing.csv"),
    file("oversize.csv", csv.padEnd(512 * 1024 + 1)),
    file("binary.csv", new Uint8Array([255])),
    file("broken.json", '[{"SKU":"private-value"'),
  ]) expect(invalid(...args, path, "--json")).toContain("Run 2 snapshot");
});
