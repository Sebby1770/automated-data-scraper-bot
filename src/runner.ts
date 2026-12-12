import { randomUUID } from "node:crypto";
import type { Alert, BotConfig, DataItem, DeliveryReceipt, PriceTrend, RunSummary, SourceHealth, SourceContract, SourceSample } from "./types.js";
import { detectAnomalies, pickPrimaryAnomaly } from "./anomaly.js";
import { recordDeliveryAttempt, recordScrapeRun, recordSkippedRun } from "./metrics.js";
import { createNotifiers } from "./notifiers/index.js";
import type { Notifier } from "./notifiers/types.js";
import { isQuietHours } from "./quiet-hours.js";
import { resolveCooldownMinutes, shouldSkipDuplicate } from "./cooldown.js";
import { evaluateRules } from "./rules.js";
import { createSourceAdapter } from "./sources/index.js";
import { createStateStore, type StateStore } from "./state/index.js";
import { pendingSnapshot, RunLedger } from "./state/operations.js";
import { createMemoryPriceHistoryStore, createPriceHistoryStore, type PriceHistoryStore, type PriceSnapshot } from "./state/price-history.js";
import { stableHash } from "./utils/hash.js";
import { getPath } from "./utils/object.js";
export { getOperations, reconcileDelivery } from "./state/operations.js";

export interface RunOptions {
  dryRun?: boolean;
  includeAlerts?: boolean;
  stateStore?: StateStore;
  priceHistoryStore?: PriceHistoryStore;
  notifiers?: Notifier[];
  consoleOutput?: (message: string) => void;
  workspace?: string;
  profile?: string;
  requestId?: string;
  beforeRun?: () => BotConfig | undefined;
}

function getScope(options: RunOptions) {
  const workspace = options.workspace ?? "default";
  const profile = options.profile ?? "config.yml";
  const suffix = workspace === "default" && profile === "config.yml" ? "" : stableHash([workspace, profile]);
  return { workspace, profile, suffix };
}

function destinations(config: BotConfig, options: RunOptions) {
  const notifiers = options.notifiers ?? createNotifiers(config.notifiers, options.consoleOutput);
  const enabled = config.notifiers.filter((n) => n.enabled !== false);
  const result = new Map<string, Notifier>();
  for (const [index, notifier] of notifiers.entries()) {
    // Label duplicate channels by their credential references, never by secret values.
    const key = options.notifiers ? index : enabled[index];
    const duplicate = notifiers.some((other, i) => i !== index && other.name === notifier.name);
    const name = duplicate ? notifier.name + "-" + stableHash(key).slice(0, 12) : notifier.name;
    result.set(name, notifier);
  }
  return result;
}

function preview(item: DataItem): SourceSample {
  const { id, sourceId, data } = item;
  const title = item.title.replace(/https?:\/\/\S+/gi, "[link]").replace(/\s+/g, " ").trim().slice(0, 200);
  const result: SourceSample = { id, sourceId, title };
  for (const field of ["price", "close", "stock"] as const) {
    const value = data[field];
    if (typeof value === "number" && Number.isFinite(value)) result[field] = value;
  }
  if (typeof data.currency === "string" && /^[A-Za-z]{3}$/.test(data.currency)) {
    result.currency = data.currency.toUpperCase();
  }
  return result;
}

function contractError(items: DataItem[], contract?: SourceContract): string | undefined {
  const minimum = contract?.minItems ?? 1;
  if (items.length < minimum) return "Expected at least " + minimum + " records, received " + items.length + ".";
  if (!contract) return;
  const identifiers = new Set<string>();
  for (const item of items) {
    if (identifiers.has(item.id)) return "Duplicate item identifiers. Check the configured identity fields.";
    identifiers.add(item.id);
    if (contract.currency && (typeof item.data.currency !== "string" ||
        item.data.currency.toUpperCase() !== contract.currency.toUpperCase())) {
      return "Currency is missing or differs from the required " + contract.currency.toUpperCase() + ".";
    }
    for (const field of contract.requiredFields ?? []) {
      const value = Object.hasOwn(item.data, field.split(".")[0]) ? getPath(item.data, field) : getPath(item, field);
      if (value == null || (typeof value === "string" && !value.trim())) return "Missing required field: " + field;
    }
  }
  if (contract.maxAgeMinutes !== undefined) {
    const latest = items.reduce((latest, { data }) => {
      const timestamp = data.publishedAt ?? data.timestamp ?? data.observedAt ??
        (data.quoteDate ? data.quoteDate + "T" + data.quoteTime : undefined);
      const ms = typeof timestamp === "number" ? (timestamp < 1e12 ? timestamp * 1000 : timestamp) : Date.parse(String(timestamp));
      return Math.max(latest, ms);
    }, -Infinity);
    if (!Number.isFinite(latest) || latest < Date.now() - contract.maxAgeMinutes * 60000) {
      return "Source readings exceeded the freshness limit or have no valid timestamp.";
    }
  }
}

function deliveryFailure(error: unknown, notifier: Notifier): Pick<DeliveryReceipt, "status" | "error"> {
  if (notifier.configurationError) return { status: "failed", error: notifier.configurationError };
  const message = error instanceof Error ? error.message : String(error);
  // Never persist provider response bodies, secret URLs or credentials.
  if (error instanceof TypeError || (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) ||
      /timeout|timed out|socket|ECONNRESET|network|fetch failed/i.test(message)) {
    return { status: "unknown", error: "Delivery outcome unknown. Reconcile with the provider before resending." };
  }
  const code = message.match(/failed with (\d{3})/i)?.[1];
  return { status: "failed", error: code ? "Provider returned HTTP " + code : "Notification rejected." };
}

async function dispatch(ledger: RunLedger, targets: Map<string, Notifier>, state: StateStore, manual = false) {
  const receipts: DeliveryReceipt[] = [];
  for (const job of ledger.pending()) {
    for (const [destination, notifier] of targets) {
      if (!ledger.claim(job.id, destination, manual)) continue;
      let result: Pick<DeliveryReceipt, "status" | "error"> = { status: "accepted" };
      try {
        await notifier.send(job.payload);
      } catch (error) {
        result = deliveryFailure(error, notifier);
      }
      receipts.push(ledger.record(job.id, destination, result.status, result.error));
      recordDeliveryAttempt(result.status);
    }
    if (ledger.allAccepted(job.id)) {
      for (const id of job.alertIds) await state.mark(id);
      ledger.complete(job.id);
    }
  }
  return receipts;
}

export async function retryDeliveries(config: BotConfig, options: RunOptions = {}): Promise<DeliveryReceipt[]> {
  if (options.dryRun || isQuietHours(config.settings.quietHours)) return [];
  const scope = getScope(options);
  const ledger = new RunLedger(scope, options.stateStore);
  try {
    if (ledger.acquire(undefined, true)) throw new Error("Watch is busy. Retry after this run completes.");
    const state = options.stateStore ?? createStateStore(config.settings.stateTtlDays, scope.suffix);
    return await dispatch(ledger, destinations(config, options), state, true);
  } finally {
    ledger.close();
  }
}

export async function runOnce(config: BotConfig, options: RunOptions = {}): Promise<RunSummary> {
  const scope = getScope(options);
  const startedAt = new Date().toISOString();
  const ledger = options.dryRun ? undefined : new RunLedger(scope, options.stateStore);
  const run = {
    runId: ledger?.id ?? randomUUID(), profile: scope.profile,
    policyRevision: config.policyRevision, policyHash: config.policyHash,
    runMode: options.dryRun ? "simulation" as const : "live" as const,
    startedAt, sourceCount: config.sources.length
  };
  try {
    const skipped = ledger?.acquire(options.requestId);
    if (skipped) {
      recordSkippedRun(skipped);
      return { ...run, skipped, finishedAt: new Date().toISOString(), itemCount: 0, matchedCount: 0, alertCount: 0, errors: [] };
    }
    const liveState = options.stateStore ?? createStateStore(config.settings.stateTtlDays, scope.suffix);
    const state = options.dryRun && liveState.snapshot ? liveState.snapshot() : liveState;
    const path = process.env.PRICE_HISTORY_FILE ?? "data/price-history.json";
    const history = options.priceHistoryStore ?? createPriceHistoryStore(scope.suffix ? path + "." + scope.suffix : path);
    const priceHistory = options.dryRun ? createMemoryPriceHistoryStore(history.snapshot()) : history;
    const pending = ledger?.pendingIds() ?? pendingSnapshot(scope, options.stateStore);
    const targets = destinations(config, options);
    const errors: string[] = [];
    const digestMode = config.settings.digestMode === true;
    const trackedFields = config.settings.priceHistoryFields ?? ["price"];
    const anomalyThreshold = config.settings.anomalyThresholdPercent ?? 20;
    const sources = await mapLimit(config.sources, config.settings.maxConcurrency, async (source) => {
      const adapter = createSourceAdapter(source, {
        userAgent: config.settings.userAgent, requestTimeoutMs: config.settings.requestTimeoutMs
      });
      const health: SourceHealth = {
        sourceId: source.id, sourceLabel: source.label ?? source.id,
        lastFetchAt: new Date().toISOString(), itemCount: 0, lastGoodAt: ledger?.lastGood(source.id)
      };
      try {
        const items = await adapter.fetchItems();
        health.itemCount = items.length;
        const samples = options.dryRun ? items.slice(0, 10).map(preview) : [];
        const staleQuote = source.type === "stooq" && items.some((item) => {
          const previous = priceHistory.getHistory(source.id, item.id, "price").at(-1);
          return previous && previous.timestamp > item.data.quoteDate + "T" + item.data.quoteTime;
        });
        const error = staleQuote ? "Quote predates the most recent observation." :
          contractError(items, config.settings.sourceContracts?.[source.id]);
        if (error) return { health: { ...health, status: "degraded" as const, error }, items: [], samples };
        return { health: { ...health, status: "healthy" as const, lastGoodAt: health.lastFetchAt }, items, samples };
      } catch (error) {
        const status = error instanceof Error ? error.message.match(/(?:failed with|HTTP) (\d{3})/)?.[1] : undefined;
        health.status = "failed";
        health.error = status ? "Fetch failed with HTTP " + status : "Unable to fetch or parse source.";
        return { health, items: [], samples: [] };
      }
    });
    const sourceHealth = sources.map(({ health }) => health);
    for (const health of sourceHealth) if (health.error) errors.push(health.sourceId + ": " + health.error);
    const items = sources.flatMap(({ items }) => items);
    ledger?.renew();
    if (ledger) await state.prune?.();
    const priceUpdates = await priceHistory.recordItems(items, trackedFields, startedAt);
    const context = { getHistory: priceHistory.getHistory.bind(priceHistory) };
    const matches = items.flatMap((item) => evaluateRules(item, config.rules, context));
    const alerts: Alert[] = [];
    const quietHoursActive = isQuietHours(config.settings.quietHours);
    for (const { alert } of matches) {
      const { data } = alert.item;
      if (data.provider === "stooq") {
        alert.id = stableHash([alert.id, data.quoteDate, data.quoteTime, data.close]);
      }
    }
    const dedupe = options.dryRun && state.snapshotKeys
      ? await state.snapshotKeys([...new Set(matches.map(({ alert }) => alert.id))])
      : state;
    for (const { rule, alert } of matches) {
      const cooldown = resolveCooldownMinutes(rule, config.settings.alertCooldownMinutes);
      if (pending.has(alert.id) || await shouldSkipDuplicate(dedupe, alert.id, cooldown)) continue;
      pending.add(alert.id);
      alerts.push(enrichAlert(alert, alert.item, priceHistory, anomalyThreshold));
    }
    let deliveries: DeliveryReceipt[] = [];
    if (ledger && !quietHoursActive) {
      if (!targets.size && alerts.length) errors.push("No notification destination is enabled.");
      ledger.enqueue(alerts, [...targets.keys()], digestMode);
      deliveries = await dispatch(ledger, targets, state);
      for (const receipt of deliveries) if (receipt.error) errors.push(receipt.destination + ": " + receipt.error);
    }
    const summary: RunSummary = {
      ...run, finishedAt: new Date().toISOString(), itemCount: items.length,
      matchedCount: matches.length, alertCount: alerts.length, errors, sourceHealth,
      deliveries, digestMode, quietHoursActive, notificationsSuppressed: Boolean(options.dryRun || quietHoursActive),
      priceHistory: priceUpdates, ...(options.includeAlerts ? { alerts } : {}),
      ...(options.dryRun ? { samples: sources.flatMap((source) => source.samples) } : {})
    };
    if (ledger) {
      ledger.finish({ ...summary, alerts }, config.settings.stateTtlDays);
      recordScrapeRun(summary);
    }
    return summary;
  } finally {
    ledger?.close();
  }
}

export async function watch(config: BotConfig, options: RunOptions = {}, onRun?: (summary: RunSummary) => Promise<void> | void): Promise<void> {
  const interval = config.settings.runIntervalSeconds * 1000;
  const tick = async () => {
    const active = options.beforeRun ? options.beforeRun() : config;
    if (!active) {
      if (!options.dryRun) {
        const ledger = new RunLedger(getScope(options), options.stateStore);
        try {
          ledger.skip("paused");
          recordSkippedRun("paused");
        } finally {
          ledger.close();
        }
      }
      return;
    }
    const slot = Math.floor(Date.now() / interval);
    const summary = await runOnce(active, { ...options, requestId: "watch-" + slot + "-" + interval });
    logSummary(summary);
    if (!summary.skipped) await onRun?.(summary);
  };
  await tick();
  setInterval(() => { void tick().catch((error) => console.error(error)); }, interval);
}

export function logSummary(summary: RunSummary): void {
  if (summary.skipped) {
    console.log("Scrape skipped: " + summary.skipped);
    return;
  }
  const errorSuffix = summary.errors.length > 0 ? `, errors=${summary.errors.length}` : "";
  const digestSuffix = summary.digestMode ? ", digest=true" : "";
  console.log(
    `Scrape complete: sources=${summary.sourceCount}, items=${summary.itemCount}, matches=${summary.matchedCount}, alerts=${summary.alertCount}${digestSuffix}${errorSuffix}`
  );

  for (const error of summary.errors) {
    console.warn(`Run error: ${error}`);
  }
}

function enrichAlert(
  alert: Alert,
  item: DataItem,
  priceHistory: PriceHistoryStore,
  anomalyThreshold: number
): Alert {
  const historyByField = priceHistory.getItemHistory(item.sourceId, item.id);
  const anomaly = pickPrimaryAnomaly(detectAnomalies(item, historyByField, anomalyThreshold));
  const priceTrend = buildPriceTrend(historyByField);

  return {
    ...alert,
    ...(anomaly ? { anomaly } : {}),
    ...(priceTrend ? { priceHistory: priceTrend } : {})
  };
}

function buildPriceTrend(historyByField: Record<string, PriceSnapshot[]>): PriceTrend | undefined {
  const [field, history] =
    Object.entries(historyByField).find(([, points]) => points.length >= 2) ?? Object.entries(historyByField)[0] ?? [];

  if (!field || !history || history.length === 0) {
    return undefined;
  }

  const changePercent = computeChangePercent(history);
  return {
    field,
    history,
    changePercent,
    direction: directionFromChange(changePercent)
  };
}

export function computeChangePercent(history: PriceSnapshot[]): number | undefined {
  if (history.length < 2) {
    return undefined;
  }

  const first = history[0].value;
  const last = history[history.length - 1].value;
  if (first === 0) {
    return undefined;
  }

  return Math.round((((last - first) / first) * 100) * 100) / 100;
}

export function directionFromChange(changePercent: number | undefined): PriceTrend["direction"] {
  if (changePercent === undefined) {
    return "flat";
  }
  if (changePercent > 0.5) {
    return "up";
  }
  if (changePercent < -0.5) {
    return "down";
  }
  return "flat";
}

async function mapLimit<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;

  async function next(): Promise<void> {
    const index = cursor;
    cursor += 1;

    if (index >= items.length) {
      return;
    }

    results[index] = await worker(items[index]);
    await next();
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

export function summarizeItems(items: DataItem[]): string {
  return items.map((item) => `${item.sourceId}: ${item.title}`).join("\n");
}