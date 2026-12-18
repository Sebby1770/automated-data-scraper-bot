import type { DeliveryReceipt, SourceHealth } from "./types.js";
import type { SkippedRun } from "./state/operations.js";
import type { QualityCheck } from "../docs/quality.js";

const emptyHolds = (): Record<QualityCheck["code"], number> => ({
  volume: 0, duplicate: 0, currency: 0, required: 0, freshness: 0, drop: 0, range: 0
});

export interface MetricsSnapshot {
  scrapeRunsTotal: number;
  alertsTotal: number;
  sourcesCount: number;
  lastRunDurationMs: number;
  deliveryAttempts: Record<DeliveryReceipt["status"], number>;
  sourceChecks: Record<NonNullable<SourceHealth["status"]>, number>;
  withheldRows: number;
  qualityHolds: Record<QualityCheck["code"], number>;
  skippedRuns: Record<SkippedRun["reason"], number>;
}

const counters: MetricsSnapshot = {
  scrapeRunsTotal: 0,
  alertsTotal: 0,
  sourcesCount: 0,
  lastRunDurationMs: 0,
  deliveryAttempts: { accepted: 0, failed: 0, unknown: 0 },
  sourceChecks: { healthy: 0, degraded: 0, failed: 0 },
  withheldRows: 0,
  qualityHolds: emptyHolds(),
  skippedRuns: { duplicate: 0, overlap: 0, paused: 0 }
};

export function recordDeliveryAttempt(status: DeliveryReceipt["status"]) {
  counters.deliveryAttempts[status] += 1;
}

export function recordSkippedRun(reason: SkippedRun["reason"]) {
  counters.skippedRuns[reason] += 1;
}

export function recordScrapeRun(summary: {
  sourceCount: number;
  alertCount: number;
  startedAt: string;
  finishedAt: string;
  sourceHealth?: SourceHealth[];
}): void {
  for (const source of summary.sourceHealth ?? []) {
    if (source.status) counters.sourceChecks[source.status] += 1;
    if (source.quality?.status === "hold") {
      counters.withheldRows += source.itemCount;
      // Multiple bad fields can fail the same rule on a single source.
      const reasons = new Set(source.quality.checks.filter(c => c.status === "hold").map(c => c.code));
      for (const code of reasons) {
        if (Object.hasOwn(counters.qualityHolds, code)) counters.qualityHolds[code] += 1;
      }
    }
  }
  counters.scrapeRunsTotal += 1;
  counters.alertsTotal += summary.alertCount;
  counters.sourcesCount = summary.sourceCount;
  counters.lastRunDurationMs =
    new Date(summary.finishedAt).getTime() - new Date(summary.startedAt).getTime();
}

export function getMetricsSnapshot(): MetricsSnapshot {
  return structuredClone(counters);
}

export function formatPrometheusMetrics(snapshot = getMetricsSnapshot()): string {
  return [
    "# HELP scrape_runs_total Total number of scrape runs completed",
    "# TYPE scrape_runs_total counter",
    `scrape_runs_total ${snapshot.scrapeRunsTotal}`,
    "# HELP alerts_total Total alerts generated across all runs",
    "# TYPE alerts_total counter",
    `alerts_total ${snapshot.alertsTotal}`,
    "# HELP sources_count Number of configured sources in the last run",
    "# TYPE sources_count gauge",
    `sources_count ${snapshot.sourcesCount}`,
    "# HELP last_run_duration_ms Duration of the most recent scrape run in milliseconds",
    "# TYPE last_run_duration_ms gauge",
    `last_run_duration_ms ${snapshot.lastRunDurationMs}`,
    "# HELP delivery_attempts_total Live notification attempts by outcome",
    "# TYPE delivery_attempts_total counter",
    ...Object.entries(snapshot.deliveryAttempts).map(([status, count]) => `delivery_attempts_total{status="${status}"} ${count}`),
    "# HELP source_checks_total Live source checks by outcome",
    "# TYPE source_checks_total counter",
    ...Object.entries(snapshot.sourceChecks).map(([status, count]) => `source_checks_total{status="${status}"} ${count}`),
    "# HELP quality_rows_held_total Records excluded by quality checks in completed live runs",
    "# TYPE quality_rows_held_total counter",
    `quality_rows_held_total ${snapshot.withheldRows}`,
    "# HELP quality_holds_total Live source holds by reason, counted once per source and reason per run",
    "# TYPE quality_holds_total counter",
    ...Object.entries(snapshot.qualityHolds).map(([reason, count]) => `quality_holds_total{reason="${reason}"} ${count}`),
    "# HELP skipped_runs_total Skipped live runs by reason",
    "# TYPE skipped_runs_total counter",
    ...Object.entries(snapshot.skippedRuns).map(([reason, count]) => `skipped_runs_total{reason="${reason}"} ${count}`),
    ""
  ].join("\n");
}

export function resetMetricsForTests(): void {
  counters.scrapeRunsTotal = 0;
  counters.alertsTotal = 0;
  counters.sourcesCount = 0;
  counters.lastRunDurationMs = 0;
  counters.deliveryAttempts = { accepted: 0, failed: 0, unknown: 0 };
  counters.sourceChecks = { healthy: 0, degraded: 0, failed: 0 };
  counters.withheldRows = 0;
  counters.qualityHolds = emptyHolds();
  counters.skippedRuns = { duplicate: 0, overlap: 0, paused: 0 };
}
