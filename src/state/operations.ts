import { mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { createDigestAlert } from "../digest.js";
import { stableHash } from "../utils/hash.js";
import type { Alert, DeliveryReceipt, RunSummary } from "../types.js";
import type { StateStore } from "./types.js";

export interface Scope {
  workspace: string;
  profile: string;
}

export interface SkippedRun {
  profile: string;
  startedAt: string;
  reason: "overlap" | "duplicate" | "paused";
}

export interface PendingMessage {
  id: string;
  payload: Alert;
  alertIds: string[];
}

type ReceiptRow = {
  message_id: string;
  run_id: string;
  profile: string;
  destination: string;
  attempts: number;
  updated: string;
  status: DeliveryReceipt["status"];
  error: string | null;
  alert_ids: string;
};

function receipt(row: ReceiptRow): DeliveryReceipt {
  return {
    messageId: row.message_id, runId: row.run_id, profile: row.profile, destination: row.destination,
    attempts: row.attempts, updatedAt: row.updated, status: row.status,
    alertIds: JSON.parse(row.alert_ids) as string[], ...(row.error ? { error: row.error } : {})
  };
}

const volatile = new WeakMap<StateStore, DatabaseSync>();
const location = () => process.env.OPERATIONS_FILE ??
  (process.env.STATE_FILE ? process.env.STATE_FILE + ".sqlite" : "data/operations.sqlite");

function open(store?: StateStore): DatabaseSync {
  if (store && volatile.has(store)) return volatile.get(store)!;
  const file = store ? ":memory:" : location();
  if (!store) mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS leases(scope TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS runs(
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, profile TEXT NOT NULL, request_id TEXT, started TEXT NOT NULL,
      summary TEXT, UNIQUE(workspace, profile, request_id));
    CREATE INDEX IF NOT EXISTS run_time ON runs(workspace, profile, started DESC);
    CREATE TABLE IF NOT EXISTS skips(workspace TEXT NOT NULL, profile TEXT NOT NULL, started TEXT NOT NULL, reason TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS skipped_time ON skips(workspace, profile, started DESC);
    CREATE TABLE IF NOT EXISTS latest_good(scope TEXT, source TEXT, observed TEXT, PRIMARY KEY(scope,source));
    CREATE TABLE IF NOT EXISTS quality_baselines(
      scope TEXT NOT NULL, source TEXT NOT NULL, accepted_count INTEGER NOT NULL CHECK(accepted_count>=0),
      PRIMARY KEY(scope,source));
    CREATE TABLE IF NOT EXISTS messages(
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      scope TEXT NOT NULL, payload TEXT NOT NULL, alert_ids TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS message_scope ON messages(scope, completed);
    CREATE TABLE IF NOT EXISTS open_alerts(
      scope TEXT NOT NULL, alert_id TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      PRIMARY KEY(scope,alert_id));
    CREATE TABLE IF NOT EXISTS receipts(
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      destination TEXT NOT NULL, status TEXT NOT NULL, updated TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY(message_id,destination));
    CREATE TABLE IF NOT EXISTS delivery_attempts(
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      destination TEXT NOT NULL, status TEXT NOT NULL, updated TEXT NOT NULL,
      attempts INTEGER NOT NULL, error TEXT, PRIMARY KEY(message_id,destination,attempts));
  `);
  if (store) volatile.set(store, db);
  return db;
}

interface RunSnapshot {
  pending: Set<string>;
  accepted: Map<string, { observed: string; count?: number }>;
}

function readSnapshot(db: DatabaseSync, key: string): RunSnapshot {
  const pending = new Set(db.prepare("SELECT alert_id FROM open_alerts WHERE scope=?").all(key)
    .map((row) => String(row.alert_id)));
  // A simulation may be the first run after an upgrade. Read the old ledger
  // without migrating it or treating a missing count as a zero-row baseline.
  const hasCounts = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='quality_baselines'").get();
  const rows = hasCounts
    ? db.prepare(`SELECT source,observed,accepted_count FROM latest_good
        LEFT JOIN quality_baselines USING(scope,source) WHERE scope=?`).all(key)
    : db.prepare("SELECT source,observed,NULL AS accepted_count FROM latest_good WHERE scope=?").all(key);
  const accepted = new Map(rows.map((row) => [String(row.source), {
    observed: String(row.observed),
    count: row.accepted_count === null ? undefined : Number(row.accepted_count)
  }]));
  return { pending, accepted };
}

export function simulationSnapshot(scope: Scope, store?: StateStore): RunSnapshot {
  const key = stableHash([scope.workspace, scope.profile]);
  const memory = store && volatile.get(store);
  if (memory) return readSnapshot(memory, key);
  if (store || !existsSync(location())) return { pending: new Set(), accepted: new Map() };
  const db = new DatabaseSync(location(), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000; BEGIN");
    const snapshot = readSnapshot(db, key);
    db.exec("COMMIT");
    return snapshot;
  } finally {
    db.close();
  }
}

export function getOperations(workspace = "default", limit = 50, profile?: string) {
  if (!existsSync(location())) return {
    runs: [] as RunSummary[], deliveries: [] as DeliveryReceipt[], attempts: [] as DeliveryReceipt[], skips: [] as SkippedRun[]
  };
  const db = open();
  try {
    const count = Math.min(500, Math.max(1, Math.trunc(limit)));
    const args = [workspace, profile ?? null, profile ?? null, count] as const;
    const runs = db.prepare(`SELECT summary FROM runs WHERE workspace=? AND (? IS NULL OR profile=?)
      AND summary IS NOT NULL ORDER BY started DESC LIMIT ?`).all(...args);
    const fetchReceipts = (table: "receipts" | "delivery_attempts") =>
      db.prepare(`SELECT m.run_id,r.profile,m.alert_ids,d.* FROM ${table} d
      JOIN messages m ON m.id=d.message_id JOIN runs r ON r.id=m.run_id
      WHERE r.workspace=? AND (? IS NULL OR r.profile=?) AND d.attempts>0
      ORDER BY d.updated DESC, d.rowid DESC LIMIT ?`).all(...args)
        .map((row) => receipt(row as unknown as ReceiptRow));
    const skips = db.prepare(`SELECT profile,started AS startedAt,reason FROM skips
      WHERE workspace=? AND (? IS NULL OR profile=?) ORDER BY started DESC LIMIT ?`).all(...args);
    return {
      runs: runs.map((row) => JSON.parse(String(row.summary)) as RunSummary),
      deliveries: fetchReceipts("receipts"), attempts: fetchReceipts("delivery_attempts"),
      skips: skips as unknown as SkippedRun[]
    };
  } finally {
    db.close();
  }
}

// The lease serializes a watch on all processes sharing this database. Transactions
// protect claims, not network calls. A lost owner cannot acknowledge another run.
export class RunLedger {
  readonly id = randomUUID();
  readonly key: string;
  private readonly db: DatabaseSync;
  private readonly ttl = Math.max(5000, Number(process.env.RUN_LEASE_MS) || 120000);
  private timer?: NodeJS.Timeout;

  constructor(private scope: Scope, private store?: StateStore) {
    this.key = stableHash([scope.workspace, scope.profile]);
    this.db = open(store);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  skip(reason: SkippedRun["reason"]) {
    this.db.prepare("INSERT INTO skips VALUES(?,?,?,?)")
      .run(this.scope.workspace, this.scope.profile, new Date().toISOString(), reason);
  }

  acquire(requestId?: string, retryOnly = false): "overlap" | "duplicate" | undefined {
    const reason = this.transaction(() => {
      const now = Date.now();
      if (this.db.prepare("SELECT 1 FROM leases WHERE scope=? AND expires>?").get(this.key, now)) return "overlap";
      if (requestId && this.db.prepare("SELECT 1 FROM runs WHERE workspace=? AND profile=? AND request_id=? AND summary IS NOT NULL")
          .get(this.scope.workspace, this.scope.profile, requestId)) return "duplicate";
      this.db.prepare("INSERT OR REPLACE INTO leases VALUES(?,?,?)").run(this.key, this.id, now + this.ttl);
      if (!retryOnly) {
        // A job interrupted before completion can be retried. Keep any outbox rows.
        this.db.prepare("UPDATE runs SET request_id=NULL WHERE workspace=? AND profile=? AND summary IS NULL")
          .run(this.scope.workspace, this.scope.profile);
        this.db.prepare("INSERT INTO runs(id,workspace,profile,request_id,started) VALUES(?,?,?,?,?)")
          .run(this.id, this.scope.workspace, this.scope.profile, requestId || null, new Date(now).toISOString());
      }
    });
    if (reason && !retryOnly) this.skip(reason);
    if (!reason) {
      this.timer = setInterval(() => {
        try { this.renew(); } catch { clearInterval(this.timer); }
      }, Math.floor(this.ttl / 3));
      this.timer.unref();
    }
    return reason;
  }

  renew() {
    const updated = this.db.prepare("UPDATE leases SET expires=? WHERE scope=? AND owner=? AND expires>?")
      .run(Date.now() + this.ttl, this.key, this.id, Date.now());
    if (!updated.changes) throw new Error("Run lease expired. Another worker may have resumed this watch.");
  }

  close() {
    clearInterval(this.timer);
    try {
      this.db.prepare("DELETE FROM leases WHERE scope=? AND owner=?").run(this.key, this.id);
    } finally {
      if (!this.store) this.db.close();
    }
  }

  snapshot(): RunSnapshot {
    return readSnapshot(this.db, this.key);
  }

  enqueue(alerts: Alert[], destinations: string[], digest: boolean) {
    if (!alerts.length || !destinations.length) return;
    this.transaction(() => {
      this.renew();
      for (const group of digest ? [alerts] : alerts.map((alert) => [alert])) {
        const id = randomUUID();
        const ids = group.map((alert) => alert.id);
        const payload = digest ? createDigestAlert(group) : group[0];
        if (digest) payload.id = "digest-" + id;
        this.db.prepare("INSERT INTO messages(id,run_id,scope,payload,alert_ids) VALUES(?,?,?,?,?)")
          .run(id, this.id, this.key, JSON.stringify(payload), JSON.stringify(ids));
        for (const alertId of ids) {
          this.db.prepare("INSERT INTO open_alerts VALUES(?,?,?)").run(this.key, alertId, id);
        }
        for (const destination of destinations) {
          this.db.prepare("INSERT INTO receipts(message_id,destination,status,updated) VALUES(?,?,?,?)")
            .run(id, destination, "pending", new Date().toISOString());
        }
      }
    });
  }

  pending(): PendingMessage[] {
    return this.db.prepare("SELECT id,payload,alert_ids FROM messages WHERE scope=? AND completed=0 ORDER BY rowid")
      .all(this.key).map((row) => ({
        id: String(row.id), payload: JSON.parse(String(row.payload)), alertIds: JSON.parse(String(row.alert_ids))
      }));
  }

  // Persist an ambiguous result BEFORE sending. A crash during the request
  // must never trigger a blind retry of a possibly accepted notification.
  claim(id: string, destination: string, manual: boolean): boolean {
    return this.transaction(() => {
      this.renew();
      const claimed = this.db.prepare(`UPDATE receipts SET status='unknown',updated=?,attempts=attempts+1,
        error='Delivery interrupted. Check provider records before resending.'
        WHERE message_id=? AND destination=? AND status IN ('pending','failed') AND (attempts<3 OR ?)`)
        .run(new Date().toISOString(), id, destination, Number(manual)).changes;
      if (claimed) this.saveAttempt(id, destination);
      return Boolean(claimed);
    });
  }

  private saveAttempt(id: string, destination: string) {
    this.db.prepare(`INSERT OR REPLACE INTO delivery_attempts(message_id,destination,status,updated,attempts,error)
      SELECT message_id,destination,status,updated,attempts,error FROM receipts WHERE message_id=? AND destination=?`)
      .run(id, destination);
  }

  record(id: string, destination: string, status: DeliveryReceipt["status"], error?: string): DeliveryReceipt {
    return this.transaction(() => {
      this.renew();
      this.db.prepare("UPDATE receipts SET status=?,updated=?,error=? WHERE message_id=? AND destination=?")
        .run(status, new Date().toISOString(), error ?? null, id, destination);
      this.saveAttempt(id, destination);
      const row = this.db.prepare(`SELECT m.run_id,m.alert_ids,d.* FROM receipts d JOIN messages m ON m.id=d.message_id
        WHERE m.id=? AND d.destination=?`).get(id, destination);
      return receipt({ ...row, profile: this.scope.profile } as ReceiptRow);
    });
  }

  reconcile(messageId: string, destination: string, outcome: "accepted" | "failed") {
    this.transaction(() => {
      this.renew();
      const result = this.db.prepare(`UPDATE receipts SET status=?, updated=?, error=?
        WHERE message_id=? AND destination=? AND status='unknown'
        AND EXISTS (SELECT 1 FROM messages WHERE id=? AND scope=? AND completed=0)`)
        .run(outcome, new Date().toISOString(), outcome === "failed" ? "Operator confirmed non-delivery." : null,
          messageId, destination, messageId, this.key);
      if (!result.changes) throw new Error("Receipt unavailable or already reconciled.");
    });
  }

  allAccepted(id: string): boolean {
    return !this.db.prepare("SELECT 1 FROM receipts WHERE message_id=? AND status!='accepted'").get(id);
  }

  complete(id: string) {
    this.transaction(() => {
      this.renew();
      this.db.prepare("UPDATE messages SET completed=1 WHERE id=?").run(id);
      this.db.prepare("DELETE FROM open_alerts WHERE message_id=?").run(id);
    });
  }

  finish(summary: RunSummary, ttlDays: number) {
    this.transaction(() => {
      this.renew();
      for (const source of summary.sourceHealth ?? []) {
        if (source.status === "healthy") {
          this.db.prepare("INSERT OR REPLACE INTO latest_good VALUES(?,?,?)").run(this.key, source.sourceId, source.lastFetchAt);
          this.db.prepare("INSERT OR REPLACE INTO quality_baselines(scope,source,accepted_count) VALUES(?,?,?)")
            .run(this.key, source.sourceId, source.itemCount);
        }
      }
      this.db.prepare("UPDATE runs SET summary=? WHERE id=?").run(JSON.stringify(summary), this.id);
      const cutoff = new Date(Date.now() - ttlDays * 86400000).toISOString();
      this.db.prepare("DELETE FROM skips WHERE workspace=? AND profile=? AND started<?")
        .run(this.scope.workspace, this.scope.profile, cutoff);
      this.db.prepare(`DELETE FROM runs WHERE workspace=? AND profile=? AND started<?
        AND NOT EXISTS (SELECT 1 FROM messages WHERE run_id=runs.id AND completed=0)
        AND NOT EXISTS (SELECT 1 FROM receipts d JOIN messages m ON d.message_id=m.id
          WHERE m.run_id=runs.id AND d.updated>=?)`)
        .run(this.scope.workspace, this.scope.profile, cutoff, cutoff);
    });
  }
}

// The next dispatch marks fully accepted messages as seen without sending again.
// A confirmed failure becomes eligible for retry under the normal attempt limits.
export function reconcileDelivery(
  workspace: string, profile: string, messageId: string, destination: string, outcome: "accepted" | "failed"
): void {
  if (outcome !== "accepted" && outcome !== "failed") throw new Error("Invalid delivery outcome.");
  const ledger = new RunLedger({ workspace, profile });
  try {
    if (ledger.acquire(undefined, true)) throw new Error("Watch is busy. Retry after this run completes.");
    ledger.reconcile(messageId, destination, outcome);
  } finally {
    ledger.close();
  }
}
