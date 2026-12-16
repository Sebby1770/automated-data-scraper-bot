import { describe, expect, it } from "vitest";
import { parse } from "csv-parse/sync";
import {
  compareSnapshots,
  diffCsv,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_COLUMNS,
  MAX_SNAPSHOT_ROWS,
  parseSnapshot,
} from "../docs/snapshot-model.js";

const compare = (a, b, key = "id") => compareSnapshots(parseSnapshot(a), parseSnapshot(b), key);

describe("parsing offline exports", () => {
  it("preserves quoted CSV, embedded line breaks, whitespace and textual IDs", () => {
    const text = '\uFEFF id ,title,note\r\n\r\n001,"Book, ""Vol. 1""","A\r\nB"\n002, Test ,\n';
    expect(parseSnapshot(text)).toEqual({
      columns: ["id", "title", "note"],
      rows: [
        ["001", 'Book, "Vol. 1"', "A\r\nB"],
        ["002", " Test ", ""],
      ],
    });
  });

  it("unions JSON columns by name, fills missing cells, and treats null as blank", () => {
    expect(
      parseSnapshot(
        '\uFEFF \n[{"id":"001","live":true,"value":0},{"id":"002","value":null,"note":"a\\":b"}]',
      ),
    ).toEqual({
      columns: ["id", "live", "value", "note"],
      rows: [
        ["001", "true", "0", ""],
        ["002", "", "", 'a":b'],
      ],
    });
  });

  it("permits unusual column names and IDs without inheriting properties", () => {
    const a = "__proto__,constructor,toString\n__proto__,a,b\nconstructor,,c";
    const b =
      '[{"__proto__":"__proto__","constructor":"a","toString":"b"},{"__proto__":"constructor","toString":"c"}]';
    const result = compare(a, b, "__proto__");
    expect(result.status).toBe("pass");
    expect(result.counts.unchanged).toBe(2);
    expect(result.records[1].after).toEqual(["constructor", "", "c"]);
  });

  it("rejects broken headers, column counts, incomplete quotes and non-flat JSON", () => {
    const errors = [
      [null, /text/],
      ["", /header/],
      ["id, ,v\nx,,1", /name/],
      ["id, id \nx,x", /once/],
      ["id,x\nx", /record 2/],
      ['id,x\nx,"broken', /quoted/],
      ["id,x\nx,\0", /UTF-8/],
      ['{"id":"a"}', /array/],
      ['[{"id":', /syntax/],
      ["[1]", /flat/],
      ["[null]", /flat/],
      ['[{"id":1,"x":[1]}]', /nested/],
      ['[{"id":1,"x":{}}]', /nested/],
      ['[{"id":"a","id":"b"}]', /once/],
      ['[{"id":"a","\\u0069d":"b"}]', /once/],
      ['[{"id":"a"," id ":"b"}]', /repeats/],
      ['[{" ":"x"}]', /name/],
      ['[{"id":"a\\u0000b"}]', /null/],
      ['[{"id":1e999}]', /safe range/],
      ['[{"id":9007199254740993}]', /safe range/],
    ];
    for (const [bad, reason] of errors) expect(() => parseSnapshot(bad), String(bad)).toThrow(reason);
  });

  it("enforces exact UTF-8 byte and cell limits independently of file extension", () => {
    const exact = '[{"id":"ñ"}]'.padEnd(MAX_SNAPSHOT_BYTES - 1);
    expect(parseSnapshot(exact).rows[0][0]).toBe("ñ");
    expect(() => parseSnapshot(exact + " ")).toThrow(/512 KiB/);
    const full = "Q".repeat(4096);
    for (const encode of [(v) => "id\n" + v, (v) => JSON.stringify([{ id: v }])]) {
      expect(parseSnapshot(encode(full)).rows[0][0]).toHaveLength(4096);
      expect(() => parseSnapshot(encode(full + "Q"))).toThrow(/4096/);
    }
  });

  it("bounds the row count and union of columns for both file formats", () => {
    const headers = Array.from({ length: MAX_SNAPSHOT_COLUMNS }, (_, i) => "c" + i);
    const values = Array.from({ length: MAX_SNAPSHOT_ROWS }, (_, i) => ({ id: i }));
    const csv = "id\n" + values.map((v) => v.id).join("\n");
    expect(parseSnapshot(csv).rows).toHaveLength(MAX_SNAPSHOT_ROWS);
    expect(parseSnapshot(JSON.stringify(values)).rows).toHaveLength(MAX_SNAPSHOT_ROWS);
    expect(() => parseSnapshot(csv + "\nextra")).toThrow(/2000/);
    expect(() => parseSnapshot(JSON.stringify([...values, { id: -1 }]))).toThrow(/2000/);
    expect(parseSnapshot(headers.join(",")).columns).toHaveLength(MAX_SNAPSHOT_COLUMNS);
    expect(() => parseSnapshot(headers.join(",") + ",x")).toThrow(/40/);
    const wide = headers.map((name) => ({ [name]: true }));
    expect(() => parseSnapshot(JSON.stringify([...wide, { x: true }]))).toThrow(/40/);
  });
});

describe("keyed offline comparison", () => {
  it("matches by trimmed case-sensitive key across column reordering and schema growth", () => {
    const result = compare(
      "id,value\nA,0\nB,2\nC,3\nD,2\nE,5",
      "value,new,id\n2,y,B\n1,n, A \n3,y,C\n2,y,D\n4,n,e",
    );
    expect(result.status).toBe("pass");
    expect(result.counts).toEqual({ added: 1, removed: 1, changed: 1, unchanged: 3, invalid: 0 });
    expect(result.records.find((r) => r.id === "A").changes).toEqual(["value"]);
    expect(result.fields.find((f) => f.name === "new")).toMatchObject({
      state: "added",
      beforeType: "absent",
      afterFilled: 5,
    });
    expect(result.fields.find((f) => f.name === "value")).toMatchObject({
      state: "stable",
      beforeIndex: 1,
      afterIndex: 0,
    });
  });

  it("retains all ambiguous rows without guessing which records correspond", () => {
    const result = compare("id,item\nA,x\nB,x\n B ,y\n ,x\nC,c", "id,item\nA,x\nA,y\nB,x\n,c\nC,c");
    expect(result.status).toBe("hold");
    expect(result.counts).toEqual({ added: 0, removed: 0, changed: 0, unchanged: 1, invalid: 8 });
    const invalid = result.records.filter((r) => r.status === "invalid");
    expect(invalid.filter((r) => r.issue.includes("Blank key"))).toHaveLength(2);
    expect(invalid.filter((r) => r.issue.includes("Duplicate key"))).toHaveLength(6);
    expect(invalid.every((r) => Boolean(r.before) !== Boolean(r.after))).toBe(true);
    expect(result.records.filter((r) => r.before)).toHaveLength(5);
    expect(result.records.filter((r) => r.after)).toHaveLength(5);
  });

  it("identifies missing keys without reporting unrelated insertions or deletions", () => {
    const result = compare("id,value\nA,23", "number,value\nB,25");
    expect(result.status).toBe("hold");
    expect(result.counts).toMatchObject({ added: 0, removed: 0, invalid: 2 });
    expect(result.reasons.join(" ")).toContain("key column");
    expect(() => compare("id\n1", "id\n1", "nope")).toThrow(/key column/);
  });

  it("flags a removed field even if all comparable values are unchanged", () => {
    const result = compare("id,fee,x\n1,45,t\n2,44,u", "x,id\nt,1\nu,2");
    expect(result.status).toBe("hold");
    expect(result.counts.unchanged).toBe(2);
    expect(result.fields[1]).toMatchObject({
      name: "fee",
      state: "removed",
      afterIndex: -1,
      afterType: "absent",
    });
    expect(result.reasons.join(" ")).toContain("fee");
  });

  it("profiles the full column, detects newly blank values and distinguishes type drift", () => {
    const a = "id,price,live,note\nA,11,true,\nB,22,false,\nC,3.00,true,";
    const b = "id,price,live,note\nA,11,true,\nB,22, ,\nC,sold,true,n";
    const result = compare(a, b);
    expect(result.status).toBe("hold");
    expect(result.fields[1]).toMatchObject({
      state: "changed",
      beforeType: "number",
      afterType: "mixed",
      afterFilled: 3,
    });
    expect(result.fields[2]).toMatchObject({
      state: "changed",
      beforeType: "boolean",
      beforeFilled: 3,
      afterFilled: 2,
    });
    expect(result.fields[3]).toMatchObject({ state: "changed", beforeType: "empty", afterType: "text" });
    expect(result.reasons).toHaveLength(2);
    expect(result.reasons.join(" ")).toMatch(/price.*mixed.*live.*blank/);
    expect(compare("id,x\n1,1\n2,a", "id,x\n1,1\n2,2").status).toBe("pass");
  });

  it("holds empty snapshots and volume drops at 25% even when the schema is unchanged", () => {
    const three = "id\nA\nB\nC";
    const four = three + "\nD";
    expect(compare(four, three).status).toBe("hold");
    expect(compare(four + "\nE", four).status).toBe("pass");
    expect(compare(four, "id\n").counts.removed).toBe(4);
    expect(compare(four, "id\n").status).toBe("hold");
    expect(compare("id\n", four).status).toBe("hold");
  });

  it("exports aligned before and after values, neutralising formulas from both sources", () => {
    const result = compare(
      'id,x\n@ID,"=SUM(1,2)"\nB,"a\nb"\nC,c',
      'x,id,qty\n" \t＋cmd",@ID,23\n"a\nb",B,0\nw,D,4',
    );
    const rows = parse(diffCsv(result), { columns: true });
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({
      Status: "changed",
      ID: "'@ID",
      ChangedCount: "1",
      "Before x": "'=SUM(1,2)",
      "After x": "' \t＋cmd",
      "After id": "'@ID",
      "After qty": "23",
    });
    expect(rows[1]).toMatchObject({ Status: "unchanged", "After x": "a\nb" });
    expect(rows[2]).toMatchObject({ Status: "added", "Before id": "", "After id": "D" });
    expect(rows[3]).toMatchObject({ Status: "removed", "Before id": "C", "After id": "" });
  });
});
