import type { DeliveryReceipt, SourceHealth } from "./types.js";
import type { SkippedRun } from "./state/operations.js";

export interface MetricsSnapshot {
  scrapeRunsTotal: number;
  alertsTotal: number;
  sourcesCount: number;
  lastRunDurationMs: number;
  deliveryAttempts: Record<DeliveryReceipt["status"], number>;
  sourceChecks: Record<NonNullable<SourceHealth["status"]>, number>;
  skippedRuns: Record<SkippedRun["reason"], number>;
}

const counters: MetricsSnapshot = {
  scrapeRunsTotal: 0,
  alertsTotal: 0,
  sourcesCount: 0,
  lastRunDurationMs: 0,
  deliveryAttempts: { accepted: 0, failed: 0, unknown: 0 },
  sourceChecks: { healthy: 0, degraded: 0, failed: 0 },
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
  counters.skippedRuns = { duplicate: 0, overlap: 0, paused: 0 };
}