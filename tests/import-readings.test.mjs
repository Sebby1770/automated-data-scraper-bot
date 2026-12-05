import { describe, it, expect } from "vitest";
import { parseReadingsCsv, MAX_CSV_ROWS, MAX_CSV_BYTES } from "../docs/import-readings.js";
import { sources, defaultDraft, previewRows, resultsCsv } from "../docs/watch-model.js";

describe("local CSV readings", () => {
  it.each(Object.keys(sources))("imports the watch desk's %s export", (source) => {
    const csv = resultsCsv(source, previewRows(source, defaultDraft(source)));
    expect(parseReadingsCsv(source, csv)).toEqual(sources[source].rows);
  });

  it("reads reordered, case-insensitive columns, a BOM, commas and escaped quotes", () => {
    const csv = '\uFEFF\r\n matchED,PRICE,book,currency\r\nfalse,.50,"A ""quoted"", title",gbp\r\n\r\ntrue,0,Free,\r\n';
    expect(parseReadingsCsv("books", csv)).toEqual([['A "quoted", title', 0.5], ["Free", 0]]);
  });

  it("preserves quoted multiline feed data and supports a file with no final newline", () => {
    expect(parseReadingsCsv("news", 'Feed,Headline\n"Local\r\nfeed","Market, housing"')).toEqual([
      ["Market, housing", "Local\r\nfeed"],
    ]);
  });

  it("rejects invalid cells with the CSV record number", () => {
    for (const csv of [
      "Book,Price\nTitle,-1", "Book,Price\nTitle,NaN", "Book,Price\nTitle,2e499",
      "Book,Price\nTitle,0x10", 'Book,Price\n"unterminated,3', 'Book,Price\n"Title"X,2',
      'Book,Price\nTi"tle,2', "Book,Price\na,b,2", "Book,Price\n,",
      "Book,Price,Currency\nA,2,USD",
    ]) expect(() => parseReadingsCsv("books", csv)).toThrow(/record 2/);
  });

  it("reports missing and ambiguous columns and empty data", () => {
    expect(() => parseReadingsCsv("quotes", "Book,Price\nA,2")).toThrow(/Observation and Close/);
    expect(() => parseReadingsCsv("books", "book,price,PRICE\nA,1,2")).toThrow(/only once/);
    expect(() => parseReadingsCsv("news", "headline,feed\n\n")).toThrow(/at least one reading/);
    expect(() => parseReadingsCsv("news", " \r\n ")).toThrow(/header/);
  });

  it("applies the row, field length, and UTF-8 byte limits", () => {
    const csv = "Book,Price\n" + "Title,1\n".repeat(MAX_CSV_ROWS);
    expect(parseReadingsCsv("books", csv)).toHaveLength(MAX_CSV_ROWS);
    expect(() => parseReadingsCsv("books", csv + "One more,1\n")).toThrow(/200 readings/);
    expect(() => parseReadingsCsv("news", "headline,feed\n" + "a".repeat(4097) + ",Feed")).toThrow(/4096 characters/);
    expect(() => parseReadingsCsv("news", "é".repeat(MAX_CSV_BYTES / 2 + 1))).toThrow(/128 KiB/);
  });
});
