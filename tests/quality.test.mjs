import { describe, expect, it } from "vitest";
import { assessQuality } from "../docs/quality.js";

const now = Date.parse("2026-12-18T03:00:00Z");
const make = (data = {}, id = "private-id") => ({
  id,
  title: "Confidential title",
  url: "https://private.example/token",
  observedAt: new Date(now).toISOString(),
  data,
});
const rows = (n) => Array.from({ length: n }, (_, i) => make({}, String(i)));
const check = (report, code) => report.checks.find((item) => item.code === code);

describe("source quality checks", () => {
  it("keeps the optional contract opt-in, with a non-empty default", () => {
    const first = assessQuality([]);
    expect(first.status).toBe("hold");
    expect(first.baselineCount).toBeNull();
    expect(first.checks).toEqual([
      { code: "volume", status: "hold", message: "Expected at least 1 records, received 0." },
    ]);
    const repeated = [make(), make(), make()];
    expect(assessQuality(repeated).status).toBe("pass");
    expect(check(assessQuality(repeated, {}), "duplicate")).toMatchObject({
      status: "hold",
      affected: 2,
      message: "Duplicate item identifiers. Check the configured identity fields.",
    });
    expect(assessQuality([], { minItems: 0 }).status).toBe("pass");
  });

  it("reports every active check and counts failures without echoing records", () => {
    const report = assessQuality(
      [
        make({ price: "secret-price", currency: "sensitive", title: " " }),
        make({ price: 93192.77, currency: "gbp" }),
      ],
      {
        minItems: 3,
        currency: "GbP",
        requiredFields: ["price", "title"],
        maxAgeMinutes: 30,
        maxDropPercent: 10,
        numericRanges: { price: { max: 100 } },
      },
      10,
      now,
    );
    expect(report.status).toBe("hold");
    expect(report.checks.map((c) => [c.code, c.status, c.affected])).toEqual([
      ["volume", "hold", undefined],
      ["duplicate", "hold", 1],
      ["currency", "hold", 1],
      ["required", "pass", 0],
      ["required", "hold", 1],
      ["freshness", "hold", undefined],
      ["drop", "hold", undefined],
      ["range", "hold", 2],
    ]);
    expect(check(report, "currency").message).toBe("Currency is missing or differs from the required GBP.");
    expect(report.checks[4].message).toBe("Missing required field: title");
    expect(JSON.stringify(report)).not.toMatch(
      /secret-price|sensitive|93192|Confidential|private-id|https|token/,
    );
  });

  it("resolves own fields from data first, preserving zero and false without falling back on a blank", () => {
    const item = make({ price: { current: 0 }, available: false, list: [3], currency: "aud" });
    expect(
      assessQuality([item], {
        requiredFields: ["price.current", "available", "title", "url", "list.0"],
        numericRanges: { "price.current": { min: 0, max: 0 }, "list.0": { min: 3 } },
        currency: "AUD",
      }).status,
    ).toBe("pass");
    for (const title of [null, undefined, " \t\n"]) {
      expect(assessQuality([make({ title })], { requiredFields: ["title"] }).status).toBe("hold");
    }
    expect(assessQuality([make({})], { currency: "USD" }).status).toBe("hold");
  });

  it("ignores inherited properties and redacts unsafe configured labels", () => {
    const data = Object.assign(Object.create({ timestamp: now, currency: "GBP", price: 12 }), {
      listing: Object.create({ stock: 100 }),
    });
    const report = assessQuality(
      [make(data)],
      {
        currency: "GBP",
        maxAgeMinutes: 15,
        requiredFields: [
          "__proto__.constructor",
          "listing.stock",
          "toString",
          "a\nb",
          "https://example.test/hidden",
        ],
        numericRanges: { price: { min: 0 }, "listing.stock": { min: 0 } },
      },
      1,
      now,
    );
    expect(report.checks.slice(2).every((c) => c.status === "hold")).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/example\.test|hidden|a\\nb/);
    expect(Object.hasOwn(Object.prototype, "stock")).toBe(false);
  });

  it("tests loss against a positive accepted count using an inclusive integer threshold", () => {
    const rule = { minItems: 0, maxDropPercent: 25 };
    for (const [current, baseline, status] of [
      [100, 40, "pass"],
      [31, 40, "pass"],
      [30, 40, "hold"],
      [29, 40, "hold"],
      [6, 7, "pass"],
      [5, 7, "hold"],
      [0, 1, "hold"],
    ]) {
      const result = assessQuality(rows(current), rule, baseline);
      expect(result.baselineCount).toBe(baseline);
      expect(check(result, "drop").status).toBe(status);
      expect(result.status).toBe(status);
    }
    expect(assessQuality(rows(71), { maxDropPercent: 29 }, 100).status).toBe("hold");
    expect(assessQuality(rows(99), { maxDropPercent: 1 }, 100).status).toBe("hold");
    expect(assessQuality([], { minItems: 0, maxDropPercent: 100 }, 10).status).toBe("hold");
    expect(assessQuality(rows(1), { maxDropPercent: 100 }, 10).status).toBe("pass");
  });

  it("awaits a positive baseline without allowing other failures to pass", () => {
    for (const value of [undefined, null, 0, -2, NaN, Infinity, 0.1]) {
      const result = assessQuality(rows(1), { maxDropPercent: 10 }, value);
      expect(result.status).toBe("pass");
      expect(result.baselineCount).toBe(value === 0 ? 0 : null);
      expect(check(result, "drop").status).toBe("pending");
    }
    const report = assessQuality([], { maxDropPercent: 10 });
    expect(report.status).toBe("hold");
    expect(check(report, "drop").status).toBe("pending");
  });

  it("accepts inclusive one-sided or paired limits, rejecting missing, blank and non-number values", () => {
    const values = [undefined, null, "", " ", "0", true, NaN, Infinity, -Infinity, [], {}, -1, 11, 0, 10];
    const report = assessQuality(
      values.map((price, i) => make({ price }, String(i))),
      {
        numericRanges: { price: { min: 0, max: 10 } },
      },
    );
    expect(check(report, "range")).toMatchObject({ field: "price", affected: 13, status: "hold" });
    const item = make({ a: 0, b: -1.5, c: 12, d: 10 });
    const passing = assessQuality([item], {
      numericRanges: {
        a: { min: 0 },
        b: { max: -1.5 },
        c: { min: 12, max: 12 },
        d: { min: 0, max: 10 },
      },
    });
    expect(passing.status).toBe("pass");
    expect(passing.checks.filter((c) => c.code === "range")).toHaveLength(4);
  });

  it("holds malformed range and drop rules if supplied without the YAML loader", () => {
    for (const bounds of [{}, { min: 4, max: 2 }, { max: "12" }, { min: NaN }, { max: Infinity }]) {
      expect(assessQuality([make({ price: 3 })], { numericRanges: { price: bounds } }).status).toBe("hold");
    }
    for (const maxDropPercent of [0, -1, 2.5, 101, Infinity]) {
      expect(assessQuality(rows(1), { maxDropPercent }).status).toBe("hold");
    }
  });

  it("supports all existing timestamp sources and the exact freshness boundary", () => {
    const test = (data) => assessQuality([make(data)], { maxAgeMinutes: 60 }, null, now).status;
    const boundary = now - 3600000;
    for (const data of [
      { publishedAt: "2026-12-18T02:00:00Z" },
      { timestamp: boundary },
      { timestamp: boundary / 1000 },
      { observedAt: new Date(boundary).toISOString() },
      { quoteDate: "2026-12-18", quoteTime: "02:00:00Z" },
    ])
      expect(test(data)).toBe("pass");
    for (const data of [
      {},
      { timestamp: boundary - 1 },
      { publishedAt: "bad", timestamp: now },
      { observedAt: {} },
      { timestamp: NaN },
      { timestamp: Infinity },
      { quoteDate: "bad", quoteTime: "unknown" },
    ])
      expect(test(data)).toBe("hold");
  });

  it("uses the newest dated record but never lets invalid timestamps disappear", () => {
    const contract = { maxAgeMinutes: 30, minItems: 0 };
    const fresh = make({ timestamp: now }, "a");
    const stale = make({ timestamp: now - 40 * 60000 }, "b");
    expect(assessQuality([fresh, stale], contract, null, now).status).toBe("pass");
    expect(assessQuality([], contract, null, now).status).toBe("hold");
    const invalid = assessQuality([fresh, make()], contract, null, now);
    expect(check(invalid, "freshness")).toMatchObject({
      status: "hold",
      message: "Source readings exceeded the freshness limit or have no valid timestamp.",
    });
  });
});
