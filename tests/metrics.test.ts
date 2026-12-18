import { describe, expect, it, beforeEach } from "vitest";
import { formatPrometheusMetrics, getMetricsSnapshot, recordScrapeRun, resetMetricsForTests } from "../src/metrics.js";

describe("metrics", () => {
  beforeEach(() => {
    resetMetricsForTests();
  });

  it("counts each held source once per cause without exporting private labels or double-counting rows", () => {
    const time = "2026-12-01T00:00:00.000Z";
    recordScrapeRun({
      sourceCount: 2, alertCount: 0, startedAt: time, finishedAt: time,
      sourceHealth: [
        { sourceId: "private", sourceLabel: "private", lastFetchAt: time, itemCount: 7, status: "degraded",
          quality: { status: "hold", baselineCount: 15, checks: [
            { code: "drop", status: "hold", message: "private" },
            { code: "range", field: "private", status: "hold", message: "private" },
            { code: "range", field: "other", status: "hold", message: "private" },
            { code: "volume", status: "pass", message: "private" }
          ] } },
        { sourceId: "other", sourceLabel: "other", lastFetchAt: time, itemCount: 20, status: "healthy" }
      ]
    });
    expect(getMetricsSnapshot()).toMatchObject({withheldRows: 7, qualityHolds: { drop: 1, range: 1, volume: 0 }});
    const body = formatPrometheusMetrics();
    expect(body).toContain('quality_holds_total{reason="range"} 1');
    expect(body).toContain("quality_rows_held_total 7");
    expect(body).not.toContain("private");
    resetMetricsForTests();
    expect(getMetricsSnapshot()).toMatchObject({withheldRows: 0, qualityHolds: { drop: 0, range: 0 }});
  });

  it("records scrape runs and formats prometheus output", () => {
    recordScrapeRun({
      sourceCount: 3,
      alertCount: 2,
      startedAt: "2026-07-05T10:00:00.000Z",
      finishedAt: "2026-07-05T10:00:01.500Z"
    });

    const snapshot = getMetricsSnapshot();
    expect(snapshot.scrapeRunsTotal).toBe(1);
    expect(snapshot.alertsTotal).toBe(2);
    expect(snapshot.sourcesCount).toBe(3);
    expect(snapshot.lastRunDurationMs).toBe(1500);

    const body = formatPrometheusMetrics(snapshot);
    expect(body).toContain("scrape_runs_total 1");
    expect(body).toContain("alerts_total 2");
    expect(body).toContain("sources_count 3");
    expect(body).toContain("last_run_duration_ms 1500");
  });
});
