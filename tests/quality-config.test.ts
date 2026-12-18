import { describe, expect, it } from "vitest";
import type { QualityReport } from "../docs/quality.js";
import { parseConfig } from "../src/config.js";
import {
  auditSummary,
  contractFor,
  demo,
  exampleSeries,
  initialLimits,
  mapSnapshots,
  replay,
  settingsYaml,
} from "../docs/gate-model.js";
import { parseSnapshot } from "../docs/snapshot-model.js";

type ReplayRun = { run: number; baselineRun: number | null; quality: QualityReport };

function sourceBlock(id = "feed") {
  return [
    "sources:",
    "  - id: " + JSON.stringify(id),
    "    type: json",
    "    url: https://example.invalid/catalogue",
    "    fields: {title: title, price: price}",
  ].join("\n");
}

const fromSettings = (settings: string, id = "feed", imported = false) =>
  parseConfig(settings + "\n" + sourceBlock(id), imported).settings.sourceContracts?.[id];

function parseRule(rule: unknown) {
  return fromSettings("settings:\n  sourceContracts:\n    feed: " + JSON.stringify(rule));
}

describe("source quality configuration", () => {
  it("leaves checks opt-in and preserves existing settings", () => {
    expect(parseConfig(sourceBlock()).settings.sourceContracts).toBeUndefined();
    expect(parseRule({})).toEqual({});
    expect(
      parseRule({ minItems: 0, currency: "aud", maxAgeMinutes: 2.5, requiredFields: [" title "] }),
    ).toEqual({ minItems: 0, currency: "AUD", maxAgeMinutes: 2.5, requiredFields: ["title"] });
    expect(() => fromSettings(settingsYaml("other", { maxDropPercent: 25 }))).toThrow(/unknown source/);
  });

  it("accepts only integer drop thresholds between 1 and 100", () => {
    for (const maxDropPercent of [1, 30, 100]) {
      expect(parseRule({ maxDropPercent })).toEqual({ maxDropPercent });
    }
    for (const maxDropPercent of [0, -1, 101, 99.9, "25", null, false]) {
      expect(() => parseRule({ maxDropPercent })).toThrow();
    }
  });

  it("validates one-sided and paired bounds without converting numeric strings", () => {
    const numericRanges = {
      "offer.price": { min: 0.5 },
      "inventory.0": { max: 0 },
      temperature: { min: -1.5, max: -1.5 },
    };
    expect(parseRule({ numericRanges })).toEqual({ numericRanges });
    for (const price of [{}, { min: null }, { max: "3" }, { min: 3, max: 2 }, { min: 1, mx: 3 }]) {
      expect(() => parseRule({ numericRanges: { price } })).toThrow();
    }
    for (const bound of [".inf", "-.inf", ".nan"]) {
      expect(() =>
        fromSettings(
          "settings:\n  sourceContracts:\n    feed:\n      numericRanges:\n        price:\n          min: " +
            bound,
        ),
      ).toThrow();
    }
  });

  it("limits field count and rejects malformed paths even alongside a valid field", () => {
    const fields = (size: number) =>
      Object.fromEntries(Array.from({ length: size }, (_, i) => ["p" + i, { min: 1 }]));
    expect(Object.keys(parseRule({ numericRanges: fields(32) })!.numericRanges!)).toHaveLength(32);
    for (const size of [0, 33]) expect(() => parseRule({ numericRanges: fields(size) })).toThrow();
    for (const path of [
      "",
      "a..b",
      ".x",
      "x.",
      "a".repeat(129),
      "constructor.price",
      "x.prototype",
      "a.__proto__",
      "__proto__",
    ]) {
      expect(() => parseRule({ numericRanges: { price: { min: 1 }, [path]: { max: 2 } } }), path).toThrow();
    }
  });
});

describe("quality replay to YAML", () => {
  it("round-trips exported settings through ordinary and imported profile validation", () => {
    for (const mapping of [
      demo,
      { source: "true", key: "null", metric: "false" },
      { source: "items", key: "code", metric: "" },
    ]) {
      const contract = contractFor(mapping, initialLimits);
      const yaml = settingsYaml(mapping.source, contract);
      for (const imported of [true, false])
        expect(fromSettings(yaml, mapping.source, imported)).toEqual(contract);
      if (!mapping.metric) expect(yaml).not.toContain("numericRanges");
    }
  });

  it("replays the synthetic events with the last accepted baseline through consecutive holds", () => {
    const contract = contractFor(demo, initialLimits);
    const runs: ReplayRun[] = replay(
      exampleSeries(),
      fromSettings(settingsYaml(demo.source, contract), demo.source, true),
    );
    expect(runs).toHaveLength(12);
    expect(runs[0]).toMatchObject({
      run: 1,
      baselineRun: null,
      quality: { status: "pass", baselineCount: null },
    });
    expect(runs[0].quality.checks.find((c) => c.code === "drop")?.status).toBe("pending");
    expect(
      runs
        .filter((r) => r.quality.status === "hold")
        .map((r) => [r.run, r.baselineRun, r.quality.checks.find((c) => c.status === "hold")?.code]),
    ).toEqual([
      [3, 2, "range"],
      [6, 5, "drop"],
      [7, 5, "drop"],
      [9, 8, "duplicate"],
    ]);
    expect(runs[7]).toMatchObject({ baselineRun: 5, quality: { status: "pass", baselineCount: 20 } });
    expect(runs[9].baselineRun).toBe(8);
    expect(auditSummary(runs, demo.source, contract, true).input).toBe("synthetic");
  });

  it("rejects invalid editor thresholds and unsafe mappings before generating settings", () => {
    for (const override of [
      { minItems: 0 },
      { minItems: 2001 },
      { minItems: " " },
      { maxDropPercent: 0 },
      { maxDropPercent: 100.5 },
      { min: "" },
      { min: "999e999" },
      { max: NaN },
      { min: 5, max: 4 },
    ])
      expect(() => contractFor(demo, { ...initialLimits, ...override })).toThrow();
    for (const override of [
      { source: "feed\ninvalid" },
      { source: "constructor" },
      { key: "" },
      { key: "__proto__" },
      { metric: "title" },
      { metric: "field.name" },
    ])
      expect(() => contractFor({ ...demo, ...override }, initialLimits)).toThrow();
    expect(() => settingsYaml("feed\n  injected: true", contractFor(demo, initialLimits))).toThrow();
  });

  it("maps two file formats by column name, treats invalid cells as failures and excludes private evidence from exports", () => {
    const mapping = { source: "inventory", key: "SKU", metric: "Cost" };
    const contract = contractFor(mapping, { minItems: "1", maxDropPercent: "25", min: "0", max: "10" });
    const files = [
      "SKU,Cost,Note\n private-sku ,0,internal-note",
      '[{"Note":"internal-note","Cost":1.25,"SKU":"private-sku"}]',
      "Cost,SKU\n4bad,private-sku",
      "SKU,Cost\nprivate-sku,",
      "SKU,Cost\nprivate-sku,4500.02",
      "SKU,Other\nprivate-sku,3",
      "Code,Cost\nprivate-sku,3",
    ].map((text) => ({ name: "internal-file.csv", snapshot: parseSnapshot(text) }));
    const mapped = mapSnapshots(files, mapping);
    expect(mapped[0].items).toEqual([{ id: "private-sku", data: { SKU: "private-sku", Cost: 0 } }]);
    expect(mapped[1].items[0].data).toEqual({ SKU: "private-sku", Cost: 1.25 });
    const runs: ReplayRun[] = replay(mapped, contract);
    expect(runs.map((r) => r.quality.status)).toEqual([
      "pass",
      "pass",
      "hold",
      "hold",
      "hold",
      "hold",
      "hold",
    ]);
    expect(runs.at(-1)?.quality.checks.find((c) => c.code === "required")?.status).toBe("hold");
    const summary = auditSummary(runs, mapping.source, contract, false);
    expect(summary.input).toBe("local");
    expect(summary.runs[2]).toMatchObject({ run: 3, count: 1, baselineRun: 2, quality: { status: "hold" } });
    for (const output of [JSON.stringify(summary), settingsYaml(mapping.source, contract)]) {
      expect(output).not.toMatch(/private-sku|internal-file|internal-note|4500\.02|4bad/);
    }
    expect(() => mapSnapshots(files.slice(0, 1), mapping)).toThrow();
    expect(() => mapSnapshots([...files, ...files], mapping)).toThrow();
  });
});
