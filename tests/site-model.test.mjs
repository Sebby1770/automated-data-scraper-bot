import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parse as parseCsv } from "csv-parse/sync";
import { loadConfig } from "../src/config.ts";
import { evaluateRule } from "../src/rules.ts";
import {
  sources, operatorsFor, defaultDraft, previewRows, createConfig,
  toYaml, restoreState, resultsCsv, destinations, intervals,
} from "../docs/watch-model.js";

const directory = mkdtempSync(join(tmpdir(), "watch-desk-test-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function loadExport(id, draft) {
  const config = createConfig(id, draft);
  const yaml = toYaml(config);
  expect(parse(yaml)).toEqual(config);
  const path = join(directory, "config.yml");
  writeFileSync(path, yaml);
  return loadConfig(path);
}

describe("watch desk exports", () => {
  const cases = Object.keys(sources).flatMap((id) =>
    operatorsFor(id).map((operator) => [id, operator]),
  );

  it.each(cases)("%s %s preview agrees with the bot rule engine", (id, operator) => {
    const source = sources[id];
    const draft = { ...defaultDraft(id), operator };
    const config = loadExport(id, draft);
    const actual = source.rows.map(([name, observation], index) =>
      evaluateRule({
        id: String(index), sourceId: source.config.id, title: name,
        data: { [source.field]: source.unit ? observation : name },
      }, config.rules[0]),
    );
    expect(previewRows(id, draft).map((row) => row.match)).toEqual(actual);
  });

  it("exports every destination and polling interval in the bot's schema", () => {
    for (const destination of Object.keys(destinations)) {
      for (const interval of Object.keys(intervals)) {
        const config = loadExport("books", { ...defaultDraft("books"), destination, interval });
        expect(config.settings.runIntervalSeconds).toBe(Number(interval));
        expect(config.notifiers[0]).toMatchObject(destinations[destination].config);
      }
    }
  });

  it("preserves quoted keywords and handles text matching case-insensitively", () => {
    const value = 'Housing: "prices"\n& demand';
    const config = loadExport("news", { ...defaultDraft("news"), value });
    expect(config.rules[0].all[0].value).toBe(value);
    expect(previewRows("news", { ...defaultDraft("news"), value: "HOUSING" })
      .filter((row) => row.match)).toHaveLength(2);
  });

  it("accepts zero and prevents invalid thresholds from becoming runnable configs", () => {
    expect(loadExport("books", { ...defaultDraft("books"), value: "0" })
      .rules[0].all[0].value).toBe(0);
    for (const value of ["", "  ", "NaN", "Infinity", "-1"]) {
      const draft = { ...defaultDraft("books"), value };
      expect(() => createConfig("books", draft)).toThrow();
      expect(previewRows("books", draft).some((row) => row.match)).toBe(false);
    }
  });

  it("round-trips filtered CSV including currency and escaped text", () => {
    const rows = previewRows("books", defaultDraft("books")).filter((row) => row.match);
    rows[0].name = 'Title, "quoted"\nsecond line';
    const parsed = parseCsv(resultsCsv("books", rows), { columns: true });
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ Book: rows[0].name, Price: "24.5", Currency: "GBP", Matched: "true" });
  });

  it("previews imported headlines and exports formula-like text as literal cells", () => {
    const records = [
      ["Housing outlook", "\t=1+2"],
      ["   +123", "@feed"],
      ["-1", "\r\n \u200B＝2"],
      ['Normal, "quoted" headline', "Feed+1"],
    ];
    const rows = previewRows("news", defaultDraft("news"), records);
    expect(rows.map((row) => row.match)).toEqual([true, false, false, false]);
    const exported = parseCsv(resultsCsv("news", rows), { columns: true });
    expect(exported.map((row) => [row.Headline, row.Feed])).toEqual([
      ["Housing outlook", "'\t=1+2"],
      ["'   +123", "'@feed"],
      ["'-1", "'\r\n \u200B＝2"],
      ['Normal, "quoted" headline', "Feed+1"],
    ]);
    expect(rows[0].observation).toBe(records[0][1]);
  });
});

describe("saved watch settings", () => {
  it("restores independent drafts and the selected source", () => {
    const state = restoreState(null);
    state.active = "news";
    state.drafts.books.value = "18.25";
    state.drafts.news.destination = "telegram";
    expect(restoreState(JSON.stringify({ version: 1, ...state }))).toEqual(state);
  });

  it("falls back safely for malformed and unsupported storage", () => {
    const defaults = restoreState(null);
    for (const raw of ["broken", "null", "[]", '{"version":2}']) {
      expect(restoreState(raw)).toEqual(defaults);
    }
    expect(restoreState(JSON.stringify({
      version: 1, active: { toString: null },
      drafts: { books: {
        value: {}, operator: "contains", interval: { toString: null },
        destination: { toString: null },
      } },
    }))).toEqual(defaults);
  });
});
