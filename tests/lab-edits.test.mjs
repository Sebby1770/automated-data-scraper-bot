import { describe, expect, it } from "vitest";
import { parse } from "csv-parse/sync";
import { compareSnapshots, parseSnapshot } from "../docs/snapshot-model.js";
import {
  createCopy,
  currentCsv,
  currentJson,
  hasDuplicate,
  originalRow,
  previewCell,
  previewExclusion,
  undo,
} from "../docs/lab-edits.js";

const working = (text) => createCopy(parseSnapshot(text));

describe("Source lab working copy", () => {
  it("preserves cell text for replay without spreadsheet prefixes or inherited properties", () => {
    const input = parseSnapshot("SKU,Price,__proto__,Note\n001,-12.45,+code,=1+1");
    expect(parseSnapshot(currentJson(input))).toEqual(input);
    expect(currentCsv(input)).toContain("'-12.45");
  });
  it("previews both repairs without mutating either original or earlier previews", () => {
    const before = parseSnapshot("id,price\nA,1\nB,2");
    const start = working("id,price\nA,\nB,2\nB,3");
    const compare = (copy) => compareSnapshots(before, copy.current, "id");
    const price = previewCell(start, start.current.rows[0], 1, "1");
    const repaired = previewExclusion(price, price.current.rows[2], "id");
    expect(compare(repaired)).toMatchObject({ status: "pass", counts: { unchanged: 2 } });
    expect(compare(price).counts.invalid).toBe(3);
    expect(compare(start).reasons).toHaveLength(2);
    expect(start.source.rows).toEqual([
      ["A", ""],
      ["B", "2"],
      ["B", "3"],
    ]);
    expect(before.rows).toEqual([
      ["A", "1"],
      ["B", "2"],
    ]);
    expect(repaired.edits[0]).toMatchObject({ origin: 1, column: 1, previous: ["A", ""], next: ["A", "1"] });
    expect(repaired.edits[1]).toMatchObject({ origin: 3, next: null, previous: ["B", "3"] });
    expect(undo(repaired)).toEqual(price);
    expect(undo(undo(repaired))).toEqual(start);
    expect(createCopy(repaired.source)).toEqual(start);
    expect(undo(start)).toBe(start);
  });

  it("targets the specific row even for identical entries, shifted positions and blank keys", () => {
    const start = working("id,n\nx,1\nx,1\n x ,2\n,3\n,3");
    const [first, second, third, fourth, fifth] = start.current.rows;
    const a = previewExclusion(start, first, "id");
    const b = previewCell(a, second, 0, "y");
    const c = previewCell(b, fifth, 0, "z");
    expect(a.current.rows[0]).toBe(second);
    expect(originalRow(c, c.current.rows[0])).toBe(2);
    expect(originalRow(c, third)).toBe(3);
    expect(originalRow(c, fourth)).toBe(4);
    expect(c.current.rows).toEqual([
      ["y", "1"],
      [" x ", "2"],
      ["", "3"],
      ["z", "3"],
    ]);
    expect(c.edits.map((edit) => edit.origin)).toEqual([1, 2, 5]);
    expect(undo(c).current.rows[3]).toBe(fifth);
    expect(undo(undo(c)).current.rows[0]).toBe(second);
    expect(undo(undo(undo(c))).current.rows[0]).toBe(first);
  });

  it("never excludes unique, blank or previous-only records", () => {
    const copy = working("id,value\na,1\n,2\n,3\nb,4\nb,4");
    for (const row of copy.current.rows.slice(0, 3)) {
      expect(hasDuplicate(copy, row, "id")).toBe(false);
      expect(() => previewExclusion(copy, row, "id")).toThrow(/duplicate/);
    }
    const previousOnly = ["b", "4"];
    expect(() => previewExclusion(copy, previousOnly, "id")).toThrow(/current file/);
    expect(() => previewCell(copy, previousOnly, 0, "x")).toThrow(/current file/);
    const remaining = previewExclusion(copy, copy.current.rows[3], "id");
    expect(() => previewExclusion(remaining, copy.current.rows[4], "id")).toThrow(/duplicate/);
  });

  it("rejects invalid edits and stale row references, allowing explicit clearing", () => {
    const copy = working("id,value\na,2");
    const row = copy.current.rows[0];
    for (const column of [-1, 0.5, 2, "0"]) {
      expect(() => previewCell(copy, row, column, "b")).toThrow(/field/);
    }
    for (const value of ["\0", "a".repeat(4097), undefined, 0]) {
      expect(() => previewCell(copy, row, 1, value)).toThrow(/4,096/);
    }
    expect(() => previewCell(copy, row, 1, "2")).toThrow(/different/);
    const cleared = previewCell(copy, row, 1, "");
    expect(cleared.current.rows[0]).toEqual(["a", ""]);
    expect(() => previewCell(cleared, row, 1, "3")).toThrow(/current file/);
  });

  it("only exports current columns and rows, using spreadsheet guards on headers and values", () => {
    const start = working(
      '[{"=id":"+a","other":"x"},{"=id":"+a","other":"y"},{"=id":"b","other":"\uFF20text"}]',
    );
    const drop = previewExclusion(start, start.current.rows[1], "=id");
    const value = '\t=SUM(1,2)\n"test"';
    const edited = previewCell(drop, drop.current.rows[0], 1, value);
    const csv = currentCsv(edited.current);
    expect(parse(csv)).toEqual([
      ["'=id", "other"],
      ["'+a", "'" + value],
      ["b", "'\uFF20text"],
    ]);
    expect(edited.current.rows[0][1]).toBe(value);
    expect(csv.endsWith("\r\n")).toBe(true);
  });
});
