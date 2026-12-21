import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { supplyHeaders } from "../docs/supply-mapping.js";
import { rankSupply, supplySummary } from "../docs/supply-model.js";

const script = fileURLToPath(new URL("../scripts/check-supply.mjs", import.meta.url));
const current = {
  sku: "private-item",
  title: "private-tent",
  variant: "2P",
  supplier: "private-vendor",
  currency: "GBP",
  pack: "1",
  price: "32",
  freight: "0",
  stock: "20",
  observed: "2026-06-10",
  expires: "2026-06-30",
  role: "current",
};
const offer = { ...current, supplier: "private-contender", price: "24.50", freight: "15", role: "offer" };
const settings = { asOf: "2026-06-15", maxAge: 14, quantity: 10 };
const csv = [Object.values(supplyHeaders), Object.values(current), Object.values(offer)]
  .map((row) => row.join(","))
  .join("\n");

let folder;
function file(name, text) {
  folder ??= mkdtempSync(join(tmpdir(), "suppliers-cli-"));
  const path = join(folder, "private-" + name);
  writeFileSync(path, text);
  return path;
}
afterEach(() => {
  if (folder) rmSync(folder, { force: true, recursive: true });
  folder = undefined;
});

function run(...args) {
  const date = args.includes("--as-of") ? [] : ["--as-of", settings.asOf];
  const result = spawnSync(process.execPath, [script, ...date, ...args], {
    encoding: "utf8",
    timeout: 5000,
  });
  expect(result.error).toBeUndefined();
  expect(result.stdout + result.stderr).not.toMatch(/private-|suppliers-cli-/i);
  return result;
}

it("matches browser summary with default age and quantity and custom CSV mapping", () => {
  const mapping = { version: 1, columns: { ...supplyHeaders, price: "private-cost" } };
  const result = run(
    "--mapping",
    file("map.json", JSON.stringify(mapping)),
    "--json",
    file("catalogue.csv", csv.replace("Price", "private-cost")),
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const expected = supplySummary(rankSupply([current, offer], settings).groups);
  expect(JSON.parse(result.stdout)).toEqual({ ...settings, rows: 2, products: 1, ...expected });
});

it("returns 1 when any line is excluded even with an eligible switch", () => {
  const stale = { ...offer, observed: "2026-05-10", supplier: "other" };
  const result = run(
    "--max-age",
    "14",
    "--quantity",
    "10",
    file("catalogue.json", JSON.stringify([current, offer, stale])),
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("1 switch");
  expect(result.stdout).toContain("1 excluded");
  expect(result.stdout).toContain("£60.00");
  expect(result.stderr).toBe("");
});

it("returns 1 for a held product with a valid current quote but no alternative", () => {
  const result = run("--json", file("current.json", JSON.stringify([current])));
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ held: 1, excluded: 0, currencies: [] });
});

it.each([
  ["repeated option", ["--max-age", "0", "--max-age", "1"]],
  ["invalid date", ["--as-of", "2024-13-01"]],
  ["unknown flag", ["--private-option"]],
  ["fractional quantity", ["--quantity", "1.5"]],
  ["age outside range", ["--max-age", "366"]],
  ["invalid quantity", ["--quantity", "0"]],
  ["extra file", ["private-other.csv"]],
])("rejects %s without echoing arguments", (_, args) => {
  const result = run(...args, file("items.csv", csv));
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("--help");
  expect(result.stdout).toBe("");
});

it("rejects a changed schema before calculating totals", () => {
  const result = run(file("changed.csv", csv.replace("Stock", "private-renamed")));
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("Stock");
  expect(result.stdout).toBe("");
});

it("rejects malformed mapping files without including their contents", () => {
  const result = run("--mapping", file("columns.json", '{"private-token":'), file("catalogue.csv", csv));
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("mapping");
  expect(result.stdout).toBe("");
});
