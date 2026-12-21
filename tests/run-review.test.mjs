import { describe, expect, it } from "vitest";
import { demo, initialLimits, exampleSeries, contractFor, mapSnapshot, replay } from "../docs/gate-model.js";
import { compareReplays, evidence } from "../docs/run-review.js";

const contract = contractFor(demo, initialLimits);
const input = exampleSeries();
const results = replay(input, contract);
function local(rows, fields = demo) {
  return mapSnapshot({ name: "local", snapshot: { columns: ["title", "price"], rows } }, fields);
}

describe("Record evidence", () => {
  it("compares sequential holds with the last accepted baseline", () => {
    const entry = results[6];
    const groups = evidence(input[6], input[entry.baselineRun - 1], demo, contract);
    expect(groups.absent.map((r) => r.id)).toEqual(Array.from({ length: 8 }, (_, i) => "Volume " + (i + 13)));
    expect(groups.changed).toHaveLength(12);
    expect(groups.issue).toHaveLength(0);
  });
  it("shows every ambiguous row without pairing either copy with a prior price", () => {
    const groups = evidence(input[8], input[7], demo, contract);
    expect(groups.issue.map((i) => [i.row, i.before, i.repeated])).toEqual([
      [1, undefined, true],
      [5, undefined, true],
    ]);
    expect(groups.absent.map((i) => i.id)).toEqual(["Volume 5"]);
    expect(groups.added.map((i) => i.id)).toEqual(["Volume 19"]);
  });
  it("handles trimmed keys, case, missing values, upper and lower limits", () => {
    const current = local([
      [" a ", "12"],
      ["a", "bad"],
      [" A", "0"],
      ["", "1"],
      ["x", "100"],
      ["__proto__", "101"],
      ["z", "1"],
    ]);
    const prior = local([
      ["a", "24"],
      ["A", "34"],
      ["x", "100"],
    ]);
    const groups = evidence(current, prior, demo, contract);
    expect(groups.issue.map((r) => r.note)).toEqual([
      "Duplicate ID",
      "Duplicate ID · Missing or invalid number",
      "Below 1",
      "Missing ID",
      "Above 100",
    ]);
    expect(groups.issue[2].before).toBe(34);
    expect(groups.other[0].id).toBe("x");
    expect(groups.added[0].id).toBe("z");
    expect(groups.absent).toHaveLength(0);
  });
  it("distinguishes the absence of a baseline from a new identifier", () => {
    const mapping = { ...demo, metric: "" };
    const first = local([["zero", ""]], mapping);
    const limits = contractFor(mapping, initialLimits);
    expect(evidence(first, null, mapping, limits).other[0].note).toBe("No baseline");
    const later = local(
      [
        ["zero", "0"],
        ["Zero", "16"],
      ],
      mapping,
    );
    const groups = evidence(later, first, mapping, limits);
    expect(groups.other[0].note).toBe("Unchanged");
    expect(groups.added[0].id).toBe("Zero");
    expect(groups.changed).toHaveLength(0);
  });
  it("keeps baseline-only records visible even when the current export is empty", () => {
    const current = local([]);
    const groups = evidence(current, input[0], demo, contract);
    expect(groups.absent).toHaveLength(16);
    expect(groups.absent[0]).toMatchObject({ id: "Volume 1", before: 12 });
  });
});

describe("Correction impact", () => {
  it("tracks changed decisions and baselines separately and keeps original inputs intact", () => {
    const next = input.slice();
    next[5] = exampleSeries(true)[5];
    const diff = compareReplays(results, replay(next, contract));
    expect(diff).toMatchObject({
      acceptedBefore: 154,
      acceptedAfter: 174,
      released: [6],
      held: [],
      baselines: [7, 8],
    });
    expect(replay(input, contract)).toEqual(results);
    expect(compareReplays(results, replay(exampleSeries(true), contract)).released).toEqual([3, 6, 7, 9]);
  });
  it("detects new downstream holds even when the replacement itself passes", () => {
    const before = [input[0], input[1], input[4]];
    const large = local(Array.from({ length: 30 }, (_, i) => [String(i), "6"]));
    const diff = compareReplays(replay(before, contract), replay([large, ...before.slice(1)], contract));
    expect(diff).toMatchObject({ released: [], held: [2, 3], baselines: [2, 3] });
    expect(diff.changes[0].baselineChanged).toBe(false);
  });
});
