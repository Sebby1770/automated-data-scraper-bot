import { describe, expect, it } from "vitest";
import { compareRules } from "../docs/compare.js";
import { defaultDraft } from "../docs/watch-model.js";

describe("rule comparison", () => {
  it("names both sides of a changed boundary and keeps the shared match", () => {
    const baseline = defaultDraft("books");
    expect(compareRules("books", baseline, { ...baseline, operator: ">=" })).toEqual({
      gained: ["The Long Coast", "A Map of Rain"],
      lost: ["Field Notes"],
      retained: 1,
    });
  });

  it("counts only retained matches and respects case-insensitive text rules", () => {
    const baseline = defaultDraft("news");
    expect(compareRules("news", baseline, { ...baseline, value: "HOUSING" })).toEqual({
      gained: [], lost: [], retained: 2,
    });
  });

  it("distinguishes an incomplete edit from a valid threshold matching no readings", () => {
    const baseline = defaultDraft("books");
    expect(compareRules("books", baseline, { ...baseline, value: "" })).toBeNull();
    expect(compareRules("books", baseline, { ...baseline, value: "0" })).toEqual({
      gained: [], lost: ["Field Notes", "Crossing Lines"], retained: 0,
    });
  });

  it("re-evaluates the pin and edited rule on the same imported rows, including repeated titles", () => {
    const baseline = defaultDraft("books");
    const draft = { ...baseline, operator: ">=" };
    const records = [["Duplicate", 42], ["Equal", 35], ["Duplicate", 2.75]];
    expect(compareRules("books", baseline, draft, records)).toEqual({
      gained: ["Duplicate"], lost: ["Duplicate"], retained: 1,
    });
    expect(compareRules("books", baseline, draft, [])).toEqual({
      gained: [], lost: [], retained: 0,
    });
  });
});
