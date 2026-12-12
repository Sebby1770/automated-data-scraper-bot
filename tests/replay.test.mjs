import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "csv-parse/sync";
import { parseCatalogue, evaluateCatalogue, decisionCsv, monthlyImpact } from "../docs/replay-model.js";

const fixture = readFileSync("docs/assets/pricing-replay.csv", "utf8");
const rows = parseCatalogue(fixture);

describe("buying desk replay", () => {
  it("reproduces the baseline, candidate and stress test with labelled misses", () => {
    expect(rows).toHaveLength(100);
    expect(evaluateCatalogue(rows, 35, 35)).toMatchObject({reviewCount:40,precision:.3,recall:1});
    expect(evaluateCatalogue(rows, 25, 35)).toMatchObject({reviewCount:15,precision:.8,recall:1,lost:25,retained:15});
    const strict = evaluateCatalogue(rows,20,35);
    expect(strict).toMatchObject({reviewCount:10,precision:.9,recall:.75,missed:3});
    expect(strict.rows.filter(r => r.eligible && !r.selected).map(r => r.event)).toEqual(["E001","E003","E006"]);
    expect(evaluateCatalogue(rows, 0, 35)).toMatchObject({reviewCount:0, precision:null, missed:12});
    expect(evaluateCatalogue(rows,35,25)).toMatchObject({gained:25,lost:0});
  });

  it("holds invalid evidence instead of scoring it", () => {
    expect(() => parseCatalogue(fixture.replace("E002", "E001"))).toThrow(/duplicate/);
    expect(() => parseCatalogue(fixture.replace("24.50", "31.00"))).toThrow(/conflicts/);
    expect(() => parseCatalogue(fixture.replace("GBP,E001", "AUD,E001"))).toThrow(/Invalid/);
  });

  it("exports safe review notes, decisions and stable catalogue fields", () => {
    const output = decisionCsv(evaluateCatalogue(rows,25,35).rows,25,35,{E001:{status:"Useful",note:"=2+2"}});
    const parsed = parse(output,{columns:true});
    expect(parsed[0]).toMatchObject({Event:"E001",Disposition:"Useful",Note:"'=2+2",Selected:"true"});
    expect(parseCatalogue(output)).toEqual(rows);
  });

  it("subtracts missed opportunity costs and handles a zero review rate", () => {
    const inputs={avoided:500,minutes:3,hourly:80,costs:800,losses:0};
    expect(monthlyImpact(inputs)).toEqual({hours:25,capacity:2000,net:1200,breakEven:200});
    expect(monthlyImpact({...inputs,losses:1500}).net).toBe(-300);
    expect(monthlyImpact({...inputs,hourly:0}).breakEven).toBeNull();
  });
});
