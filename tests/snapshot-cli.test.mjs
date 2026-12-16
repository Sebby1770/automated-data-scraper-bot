import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { parse } from "csv-parse/sync";
import { afterEach, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../scripts/check-snapshots.mjs", import.meta.url));
const previous = fileURLToPath(new URL("../docs/assets/catalogue-previous.csv", import.meta.url));
const current = fileURLToPath(new URL("../docs/assets/catalogue-current.csv", import.meta.url));
const fixtures = [previous, current, "--key", "SKU"];
function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 5000 });
}

let folder;
function file(name, text) {
  folder ??= mkdtempSync(join(tmpdir(), "snapshot-cli-"));
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
}
afterEach(() => {
  if (folder) rmSync(folder, { force: true, recursive: true });
  folder = undefined;
});

it("reports a hold on the public examples without exposing records in the JSON summary", () => {
  const result = run(...fixtures, "--json");
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toBe("");
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({
    key: "SKU",
    status: "hold",
    previousRows: 24,
    currentRows: 26,
    counts: { added: 3, removed: 2, changed: 5, unchanged: 16, invalid: 3 },
  });
  expect(report.reasons.length).toBeGreaterThan(0);
  expect(report.fields).toHaveLength(6);
  expect(report).not.toHaveProperty("records");
  expect(result.stdout).not.toMatch(/Overland|Daypack|TR-1008|Perth/);
});

it("compares JSON with CSV offline and yields a passing text summary for valid changes", () => {
  const csv = file("before.csv", "SKU,Title\n1,Test\n");
  const json = file("after.json", '[{"Title":"Revised","SKU":"1"}]');
  const result = run(csv, json, "--key=SKU");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("PASS");
  expect(result.stdout).toContain("1 changed");
  expect(result.stdout).not.toContain("Revised");
});

it("writes only spreadsheet-safe data to CSV, including when the report is on hold", () => {
  const held = run(...fixtures, "--csv");
  expect(held.status, held.stderr).toBe(1);
  expect(parse(held.stdout, { columns: true })).toHaveLength(29);
  const source = file("example.csv", "SKU,Title\n1,=SUM(1)\n");
  const safe = run(source, source, "--key", "SKU", "--csv");
  expect(safe.status, safe.stderr).toBe(0);
  const records = parse(safe.stdout);
  expect(records[1]).toContain("'=SUM(1)");
  expect(records[1]).not.toContain("=SUM(1)");
});

it("explains usage and distinguishes argument errors from holds", () => {
  const help = run("--help");
  expect(help.status, help.stderr).toBe(0);
  expect(help.stdout).toContain("--key");
  for (const args of [
    [previous, current],
    [...fixtures, "--csv", "--json"],
    [...fixtures, "--key", "Title"],
    [previous, "--key", "SKU"],
  ]) {
    const result = run(...args);
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--help");
  }
});

it("keeps a multiline field name on a single terminal report line", () => {
  const source = file("earlier.json", JSON.stringify([{ SKU: "one", "Amount\nPASS": 10 }]));
  const target = file("later.json", JSON.stringify([{ SKU: "one" }]));
  const result = run(source, target, "--key", "SKU");
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toMatch(/^HOLD/);
  expect(result.stdout).not.toMatch(/^PASS/m);
});

it("bounds local UTF-8 input and identifies the failing file", () => {
  const bytes = 512 * 1024;
  const content = '[{"SKU":"one"}]';
  const within = file("within.json", content.padEnd(bytes));
  const tooLarge = file("oversize.json", content.padEnd(bytes + 1));
  const binary = file("invalid.csv", new Uint8Array([83, 75, 85, 10, 255]));
  const pass = run(within, within, "--key", "SKU");
  expect(pass.status, pass.stderr).toBe(0);
  for (const path of [tooLarge, binary, folder, join(folder, "missing.csv")]) {
    const result = run(previous, path, "--key", "SKU");
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain("Current snapshot");
    expect(result.stdout).toBe("");
  }
});
