import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { writePlan } from "../docs/basket-input.js";
import { basketReport } from "../docs/basket-export.js";
import { planBasket } from "../docs/basket-model.js";
import { supplyHeaders } from "../docs/supply-mapping.js";

const script = fileURLToPath(new URL("../scripts/check-basket.mjs", import.meta.url));
const settings = {
  asOf: "2026-06-15",
  currency: "GBP",
  maxAge: 14,
  limit: 2,
  quantity: 10,
  quantities: [{ sku: "private-A", quantity: 2 }],
  fees: [{ supplier: "private-Alternative", amount: 500 }],
};
const current = {
  sku: "private-A",
  title: "private-title",
  variant: "private-variant",
  supplier: "private-Current",
  currency: "GBP",
  role: "current",
  pack: "1",
  price: "30",
  freight: "0",
  stock: "100",
  observed: "2026-06-11",
  expires: "2026-06-20",
};
const offer = { ...current, role: "offer", supplier: "private-Alternative", price: "20", freight: "90" };
const lines = [current, offer, { ...current, sku: "private-B" }, { ...offer, sku: "private-B" }];
let folder;
function file(name, content) {
  folder ??= mkdtempSync(join(tmpdir(), "basket-cli-"));
  const path = join(folder, "private-" + name);
  writeFileSync(path, content);
  return path;
}
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});
function run(...args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 5000 });
  expect(result.error).toBeUndefined();
  expect(result.stdout + result.stderr).not.toMatch(/private-|basket-cli-/i);
  return result;
}

it("returns the same aggregate report as the browser for a custom mapping and one shared fee", () => {
  const columns = { ...supplyHeaders, price: "private-Cost" };
  const csv = [Object.values(columns), ...lines.map((row) => Object.keys(columns).map((k) => row[k]))]
    .map((row) => row.join(","))
    .join("\n");
  const result = run(
    "--json",
    "--plan",
    file("settings.json", writePlan(settings)),
    "--mapping",
    file("map.json", JSON.stringify({ version: 1, columns })),
    file("quotes.csv", csv),
  );
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report).toEqual(basketReport(planBasket(lines, settings), settings));
  expect(report.plan).toEqual({ goods: 24000, freight: 500, total: 24500, suppliers: 1 });
});

it("replaces existing quantities from a separate demand file and excludes omitted products", () => {
  const result = run(
    "--plan",
    file("settings.json", writePlan(settings)),
    "--demand",
    file("demand.csv", "SKU,Quantity\nprivate-B,3"),
    file("quotes.json", JSON.stringify(lines)),
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("1 excluded");
  expect(result.stdout).toContain("£65.00");
  expect(result.stdout).toContain("£25.00");
});

it("signals a held product even if other products can be planned", () => {
  const quotes = [...lines.slice(0, 2), { ...lines[2], stock: "0" }];
  const result = run(
    "--plan",
    file("plan.json", writePlan(settings)),
    "--json",
    file("quotes.json", JSON.stringify(quotes)),
  );
  expect(result.status, result.stderr).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ held: 1, switched: 1, plan: { total: 4500 } });
});

it("reports no order when a single supplier cannot cover both products", () => {
  const quotes = [current, { ...current, sku: "private-B", supplier: "private-Other" }];
  const plan = writePlan({ ...settings, limit: 1, fees: [] });
  const result = run(
    "--plan",
    file("plan.json", plan),
    "--json",
    file("quotes.json", JSON.stringify(quotes)),
  );
  expect(result.status, result.stderr).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ plan: null, saving: null, unplanned: 2 });
});

it.each(["missing", "duplicate", "unknown", "unreadable", "invalid-json", "oversize", "demand"])(
  "fails on %s input without echoing private file names or contents",
  (scenario) => {
    const args = ["--plan", file("settings.json", writePlan(settings))];
    if (scenario === "missing") args.length = 0;
    if (scenario === "duplicate") args.push(...args);
    if (scenario === "unknown") args.push("--private-flag");
    if (scenario === "unreadable") args[1] = join(folder, "private-no-file");
    if (scenario === "invalid-json") args[1] = file("malformed.json", '{"private-field":');
    if (scenario === "oversize") args[1] = file("long.json", " ".repeat(512 * 1024 + 1));
    if (scenario === "demand") args.push("--demand", file("demand.csv", "SKU,Quantity\nprivate-unknown,3"));
    const result = run(...args, file("quotes.json", JSON.stringify(lines)));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--help");
    expect(result.stdout).toBe("");
  },
);
