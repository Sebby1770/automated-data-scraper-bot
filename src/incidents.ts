import type { SourceHealth } from "./types.js";
import type { QualityCheck } from "../docs/quality.js";

export const checkNames: Record<QualityCheck["code"], string> = {
  volume: "Record count",
  duplicate: "Unique IDs",
  currency: "Currency",
  required: "Required field",
  freshness: "Freshness",
  drop: "Volume change",
  range: "Numeric range",
};

export function state(s: SourceHealth) {
  if (s.status === "failed") return "failed";
  if (s.status === "degraded" || s.quality?.status === "hold") return "hold";
  if (s.error) return "unknown";
  if (s.status === "healthy" || s.quality?.status === "pass") return "pass";
  return "unknown";
}

export function needsAttention(source: SourceHealth) {
  return state(source) === "hold" || state(source) === "failed";
}

type Run = { id: string; started: string; health?: SourceHealth[] };
export type Reading = Pick<Run, "id" | "started"> & {
  source: SourceHealth;
  position: number;
  recovered: boolean;
};

export type Incident = {
  first: Reading;
  last: Reading;
  recovery?: Reading;
  held: number;
  failed: number;
  heldRows: number;
  causes: Set<string>;
};

// Runs arrive newest first. One source can be absent from a run, and older
// runs may have no health verdict. Neither is evidence of recovery.
export function analyzeHistory(runs: Run[]) {
  const history = new Map<string, Reading[]>();
  const incidents: Incident[] = [];
  const seen = new Set<string>();
  let runCount = 0;
  for (const { id, started, health } of runs) {
    if (seen.has(id)) continue;
    seen.add(id);
    const position = runCount++;
    for (const source of health ?? []) {
      const readings = history.get(source.sourceId) ?? [];
      if (readings.at(-1)?.id === id) continue;
      readings.push({ id, started, source, position, recovered: false });
      history.set(source.sourceId, readings);
    }
  }
  for (const readings of history.values()) {
    let open: Incident | undefined;
    for (let i = readings.length - 1; i >= 0; i--) {
      const r = readings[i];
      const status = state(r.source);
      if (status === "unknown") continue;
      if (status === "pass") {
        if (open) {
          open.recovery = r;
          r.recovered = true;
          open = undefined;
        }
        continue;
      }
      if (!open) {
        open = { first: r, last: r, held: 0, failed: 0, heldRows: 0, causes: new Set() };
        incidents.push(open);
      }
      open.last = r;
      if (status === "failed") {
        open.failed++;
        open.causes.add("Source read failed");
        continue;
      }
      // The entire batch was held. Multiple rules can flag the same rows.
      open.held++;
      if (Number.isSafeInteger(r.source.itemCount) && r.source.itemCount > 0) {
        open.heldRows += r.source.itemCount;
      }
      const holds = r.source.quality?.checks?.filter((c) => c.status === "hold") ?? [];
      if (!holds.length) open.causes.add("Quality hold");
      for (const check of holds) {
        open.causes.add(Object.hasOwn(checkNames, check.code) ? checkNames[check.code] : "Quality hold");
      }
    }
  }
  incidents.sort(
    (a, b) =>
      Number(!!a.recovery) - Number(!!b.recovery) ||
      (a.recovery ?? a.last).position - (b.recovery ?? b.last).position,
  );
  return { history, incidents, runCount };
}

export function evidence(incident: Incident) {
  const { first, last, recovery, held, failed } = incident;
  const elapsed = Date.parse((recovery ?? last).started) - Date.parse(first.started);
  return {
    observedMs: Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null,
    // Include gaps since the last affected run while an incident remains open.
    missingOrUnknown: first.position - (recovery?.position ?? -1) - held - failed,
  };
}

function timestamp(reading?: Reading) {
  if (!reading) return null;
  const time = Date.parse(reading.started);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

// Only fixed cause names, aliases, dates and counts leave the workspace.
// Never serialize a Reading, which can contain IDs, labels, errors and fields.
export function incidentReport(incidents: Incident[], runCount: number) {
  const aliases = new Map<string, number>();
  return {
    runsReviewed: runCount,
    incidents: incidents.map((incident) => {
      const { first, last, recovery, held, failed, heldRows, causes } = incident;
      const id = first.source.sourceId;
      if (!aliases.has(id)) aliases.set(id, aliases.size + 1);
      return {
        source: "Source " + aliases.get(id),
        status: recovery ? "recovered" : "open",
        firstIssueAt: timestamp(first),
        lastIssueAt: timestamp(last),
        recoveredAt: timestamp(recovery),
        ...evidence(incident),
        heldRuns: held,
        failedRuns: failed,
        heldRows,
        causes: [...causes],
      };
    }),
  };
}
