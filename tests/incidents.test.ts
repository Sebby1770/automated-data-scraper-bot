import { describe, expect, it } from "vitest";
import { analyzeHistory, evidence, incidentReport, state } from "../src/incidents.js";
import type { SourceHealth } from "../src/types.js";

function source(sourceId: string, status?: SourceHealth["status"], itemCount = 7): SourceHealth {
  return {
    sourceId,
    status,
    itemCount,
    sourceLabel: "Confidential private source",
    lastFetchAt: "2026-05-12T14:00:00Z",
  };
}

function run(minute: number, ...health: SourceHealth[]) {
  return {
    id: "internal-run-" + minute,
    started: new Date(Date.UTC(2026, 4, 12, 14, minute)).toISOString(),
    health,
  };
}

const held: SourceHealth = {
  ...source("supplier", "degraded"),
  error: "private error",
  quality: {
    status: "hold",
    baselineCount: 88,
    checks: [
      { code: "drop", status: "hold", message: "private message" },
      { code: "range", status: "hold", field: "secret margin", affected: 6, message: "private" },
      { code: "range", status: "hold", field: "private cost", affected: 4, message: "private" },
      { code: "currency", status: "pass", message: "private" },
    ],
  },
};
const healthy = source("supplier", "healthy");
const failed = source("supplier", "failed");

describe("source incident evidence", () => {
  it("counts each held batch once, even across several failures or duplicate runs", () => {
    const second = run(2, held, held);
    const { incidents, runCount, history } = analyzeHistory([run(3, failed), second, second, run(1, held)]);
    expect(runCount).toBe(3);
    expect(history.get("supplier")).toHaveLength(3);
    expect(incidents).toHaveLength(1);
    expect(incidents[0]).toMatchObject({ heldRows: 14, held: 2, failed: 1 });
    expect([...incidents[0].causes]).toEqual(["Volume change", "Numeric range", "Source read failed"]);
    expect(evidence(incidents[0])).toEqual({ observedMs: 120000, missingOrUnknown: 0 });
  });

  it("keeps missing and legacy reads unresolved and stops the clock at the last issue", () => {
    const unknown = { ...source("supplier"), lastGoodAt: run(5).started };
    const { incidents, history } = analyzeHistory([
      run(9),
      run(8, unknown),
      run(7, failed),
      run(6, unknown),
      run(5, source("other", "healthy")),
      run(4, held),
      run(3, healthy),
    ]);
    expect(incidents).toHaveLength(1);
    expect(incidents[0].recovery).toBeUndefined();
    expect(evidence(incidents[0])).toEqual({ observedMs: 180000, missingOrUnknown: 4 });
    expect(history.get("supplier")?.some((r) => r.recovered)).toBe(false);
    expect(state(unknown)).toBe("unknown");
    expect(state({ ...healthy, error: "contradictory legacy data" })).toBe("unknown");
    expect(state({ ...healthy, quality: held.quality })).toBe("hold");
  });

  it("uses the first confirmed pass for recovery, including historical reports without a status", () => {
    const pass: SourceHealth = {
      ...source("supplier"),
      quality: { status: "pass", checks: [], baselineCount: null },
    };
    const { incidents, history } = analyzeHistory([
      run(5, healthy),
      run(4, pass),
      run(3),
      run(2, source("supplier")),
      run(1, failed),
    ]);
    expect(incidents[0].recovery?.id).toBe(run(4).id);
    expect(history.get("supplier")?.map((r) => r.recovered)).toEqual([false, true, false, false]);
    expect(evidence(incidents[0])).toEqual({ observedMs: 180000, missingOrUnknown: 2 });
  });

  it("separates recurrences and orders open first then newest evidence per group", () => {
    const { incidents, runCount } = analyzeHistory([
      run(6, healthy),
      run(5, held),
      run(4, source("other", "failed")),
      run(3, source("third", "degraded")),
      run(2, healthy),
      run(1, failed),
    ]);
    const report = incidentReport(incidents, runCount);
    expect(report.incidents.map((i) => [i.source, i.status, i.firstIssueAt])).toEqual([
      ["Source 1", "open", run(4).started],
      ["Source 2", "open", run(3).started],
      ["Source 3", "recovered", run(5).started],
      ["Source 3", "recovered", run(1).started],
    ]);
    expect(report.incidents[1].causes).toEqual(["Quality hold"]);
    expect(report.incidents[1].observedMs).toEqual(0);
    expect(JSON.stringify(report)).not.toMatch(
      /confidential|internal-run|supplier|private|secret|other|third|baseline|affected/i,
    );
  });

  it("never exports malformed dates or unexpected check codes from older payloads", () => {
    const old = {
      ...held,
      quality: { ...held.quality, checks: [{ status: "hold", code: "private" }] },
    } as unknown as SourceHealth;
    const { incidents, runCount } = analyzeHistory([run(4, healthy), { ...run(1, old), started: "private" }]);
    const report = incidentReport(incidents, runCount);
    expect(report.incidents[0]).toMatchObject({
      causes: ["Quality hold"],
      observedMs: null,
      firstIssueAt: null,
    });
    expect(JSON.stringify(report)).not.toContain("private");
  });

  it("does not infer incidents from unknown or healthy data", () => {
    expect(analyzeHistory([run(3, healthy), run(2, source("supplier")), run(1)]).incidents).toEqual([]);
    expect(analyzeHistory([]).incidents).toEqual([]);
  });
});
