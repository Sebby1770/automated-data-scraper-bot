import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { AccessError, type DashboardUser } from "./access.js";
import { fixtureTime, readCatalogue, replay } from "./replay.js";
import type { compareCatalogue } from "./policy-preview.js";
import { importRequest, listOutcomes, outcomeSchema, parseOrders, reconcileOrders } from "./outcomes.js";
import { stableHash } from "./utils/hash.js";
import type { BotConfig, RunSummary } from "./types.js";

export const disposition = z
  .object({
    id: z.string().min(1).max(200),
    version: z.number().int().nonnegative(),
    status: z.enum(["open", "assigned", "useful", "dismissed", "snoozed"]),
    owner: z.string().trim().max(80).default(""),
    note: z.string().trim().max(500).default(""),
    until: z.string().datetime().optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (
      (item.status === "assigned" && !item.owner) ||
      (item.status === "dismissed" && !item.note) ||
      (item.status === "snoozed" && (!item.until || Date.parse(item.until) <= Date.now()))
    )
      ctx.addIssue({
        code: "custom",
        message: "Assignment needs an owner, dismissal a reason, and snooze a future expiry.",
      });
  });
export const threshold = z
  .object({
    rule: z.number().int().nonnegative(),
    clause: z.enum(["all", "any"]),
    index: z.number().int().nonnegative(),
    value: z.number().finite(),
    reason: z.string().trim().min(1).max(300),
  })
  .strict();
export type PolicyChange = z.infer<typeof threshold> | { source: string; selector: string; reason: string };
type Person = Pick<DashboardUser, "workspace" | "name">;
type Comparison = ReturnType<typeof compareCatalogue>;
interface Revision {
  comparison?: Comparison;
  id: number;
  fingerprint: string;
  change: PolicyChange;
  actor: string;
  created: string;
}
export function applyChange(config: BotConfig, change: PolicyChange) {
  const copy = structuredClone(config);
  if ("selector" in change) {
    const source = copy.sources.find((s) => s.id === change.source);
    if (
      !source ||
      source.type !== "html" ||
      !source.fields.price ||
      source.fields.price.attr ||
      !["number", "price"].includes(source.fields.price.transform ?? "") ||
      !/^\.[a-zA-Z][\w-]{0,63}$/.test(change.selector)
    )
      throw new AccessError(400, "Select an HTML source with a numeric text price.");
    source.fields.price.selector = change.selector;
    return copy;
  }
  const condition = copy.rules[change.rule]?.[change.clause]?.[change.index];
  if (
    !condition ||
    typeof condition.value !== "number" ||
    !["<", "<=", ">", ">=", "==", "!="].includes(condition.operator)
  )
    throw new AccessError(400, "Choose a numeric threshold from the current profile.");
  condition.value = change.value;
  return copy;
}

export class ReviewStore {
  private db: DatabaseSync;
  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS cases (
        workspace TEXT, profile TEXT, id TEXT, evidence TEXT, created TEXT, version INTEGER DEFAULT 0,
        review TEXT, PRIMARY KEY(workspace,profile,id));
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY, workspace TEXT, profile TEXT, actor TEXT, action TEXT, detail TEXT, created TEXT);
      CREATE TABLE IF NOT EXISTS revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT, profile TEXT, actor TEXT, fingerprint TEXT, patch TEXT, created TEXT);
      CREATE TABLE IF NOT EXISTS comparisons (
        revision INTEGER PRIMARY KEY REFERENCES revisions(id), report TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (
        workspace TEXT, profile TEXT, active INTEGER DEFAULT 0, paused INTEGER DEFAULT 0,
        PRIMARY KEY(workspace,profile));
      CREATE INDEX IF NOT EXISTS by_case_date ON cases(workspace,profile,created);
      CREATE INDEX IF NOT EXISTS by_event ON events(workspace,profile,seq);`);
    this.db.exec(outcomeSchema);
  }
  close() {
    this.db.close();
  }
  private tx<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private audit(user: Person, profile: string, action: string, detail: string) {
    this.db
      .prepare("INSERT INTO events(workspace,profile,actor,action,detail,created) VALUES(?,?,?,?,?,?)")
      .run(user.workspace, profile, user.name, action, detail, new Date().toISOString());
  }
  settings(workspace: string, profile: string) {
    const row = this.db
      .prepare("SELECT active,paused FROM settings WHERE workspace=? AND profile=?")
      .get(workspace, profile);
    return { active: Number(row?.active ?? 0), paused: Boolean(row?.paused) };
  }
  private revision(workspace: string, profile: string, id: number): Revision {
    const row = this.db
      .prepare(
        "SELECT id,actor,fingerprint,patch,created,report FROM revisions LEFT JOIN comparisons ON comparisons.revision=revisions.id WHERE workspace=? AND profile=? AND id=?",
      )
      .get(workspace, profile, id);
    if (!row) throw new AccessError(404, "Revision unavailable.");
    return {
      id,
      comparison: row.report ? JSON.parse(String(row.report)) : undefined,
      actor: String(row.actor),
      created: String(row.created),
      fingerprint: String(row.fingerprint),
      change: JSON.parse(String(row.patch)),
    };
  }
  activeConfig(
    workspace: string,
    profile: string,
    config: BotConfig,
    active = this.settings(workspace, profile).active,
  ) {
    if (!active) return config;
    const revision = this.revision(workspace, profile, active);
    if (revision.fingerprint !== stableHash(config))
      throw new AccessError(409, "Profile changed. Revert to the file before publishing a new threshold.");
    return applyChange(config, revision.change);
  }
  draft(user: Person, profile: string, config: BotConfig, change: PolicyChange, comparison?: Comparison) {
    applyChange(config, change);
    return this.tx(() => {
      const value = this.db
        .prepare(
          "INSERT INTO revisions(workspace,profile,actor,fingerprint,patch,created) VALUES(?,?,?,?,?,?)",
        )
        .run(
          user.workspace,
          profile,
          user.name,
          stableHash(config),
          JSON.stringify(change),
          new Date().toISOString(),
        );
      const id = Number(value.lastInsertRowid);
      if (comparison)
        this.db
          .prepare("INSERT INTO comparisons(revision,report) VALUES(?,?)")
          .run(id, JSON.stringify(comparison));
      this.audit(user, profile, "draft", "Revision " + id + " · " + change.reason);
      return id;
    });
  }
  activate(user: Person, profile: string, config: BotConfig, id: number, expected: number, reason: string) {
    this.tx(() => {
      if (this.settings(user.workspace, profile).active !== expected)
        throw new AccessError(409, "Active revision changed. Reload before publishing.");
      if (id && this.revision(user.workspace, profile, id).fingerprint !== stableHash(config))
        throw new AccessError(409, "Draft is for a different profile version.");
      this.db
        .prepare(
          "INSERT INTO settings(workspace,profile,active) VALUES(?,?,?) ON CONFLICT(workspace,profile) DO UPDATE SET active=excluded.active",
        )
        .run(user.workspace, profile, id);
      this.audit(user, profile, "activate", (id ? "Revision " + id : "Base file") + " · " + reason);
    });
  }
  pause(user: Person, profile: string, paused: boolean) {
    this.tx(() => {
      this.db
        .prepare(
          "INSERT INTO settings(workspace,profile,paused) VALUES(?,?,?) ON CONFLICT(workspace,profile) DO UPDATE SET paused=excluded.paused",
        )
        .run(user.workspace, profile, Number(paused));
      this.audit(user, profile, paused ? "pause" : "resume", "Live delivery");
    });
  }
  record(user: Person, profile: string, summary: RunSummary) {
    if (summary.runMode === "simulation" || summary.skipped) return;
    this.tx(() => {
      const put = this.db.prepare(
        "INSERT OR IGNORE INTO cases(workspace,profile,id,evidence,created) VALUES(?,?,?,?,?)",
      );
      for (const alert of summary.alerts ?? []) {
        const id = stableHash([summary.runId ?? summary.startedAt, alert.id]);
        const evidence = {
          id,
          title: alert.title.slice(0, 400),
          source: alert.sourceLabel,
          rule: alert.ruleName,
          observed: alert.item.observedAt,
          conditions: alert.conditions,
          run: summary.runId,
          item: alert.item.id,
          fingerprint: stableHash(alert.item.data),
          values: Object.fromEntries(
            Object.entries(alert.item.data).filter(
              ([field, value]) =>
                ["price", "close", "stock", "quantity", "currency", "amount", "availability"].includes(
                  field,
                ) &&
                (typeof value === "number" ||
                  typeof value === "boolean" ||
                  (typeof value === "string" && value.length < 50)),
            ),
          ),
          prior: alert.priceHistory?.history.at(-2)?.value,
          revision: summary.policyRevision ?? this.settings(user.workspace, profile).active,
          policyHash: summary.policyHash,
          suppressed: summary.notificationsSuppressed ?? false,
          alertId: alert.id,
        };
        put.run(user.workspace, profile, id, JSON.stringify(evidence), summary.finishedAt);
      }
    });
  }
  seed(workspace: string, profile: string) {
    const fixture = replay(readCatalogue());
    this.tx(() => {
      const put = this.db.prepare(
        "INSERT OR IGNORE INTO cases(workspace,profile,id,evidence,created) VALUES(?,?,?,?,?)",
      );
      for (const row of fixture.rows.filter((r) => r.selected)) {
        const evidence = {
          id: row.id,
          item: row.id,
          title: row.title,
          source: "Synthetic catalogue",
          rule: "Offer at or below £25",
          observed: fixtureTime,
          run: "replay",
          revision: 0,
          prior: row.prior / 100,
          fingerprint: fixture.fixtureHash,
          values: {
            price: row.price / 100,
            currency: "GBP",
            alternative: row.alternative / 100,
            stock: row.stock,
            editionMatch: row.edition,
          },
          reason: row.reason,
          alertId: row.id,
        };
        put.run(workspace, profile, row.id, JSON.stringify(evidence), fixtureTime);
      }
    });
  }
  review(user: Person, profile: string, edit: z.infer<typeof disposition>) {
    return this.tx(() => {
      const result = this.db
        .prepare(
          "UPDATE cases SET review=?,version=version+1 WHERE workspace=? AND profile=? AND id=? AND version=?",
        )
        .run(
          JSON.stringify({ ...edit, until: edit.status === "snoozed" ? edit.until : undefined }),
          user.workspace,
          profile,
          edit.id,
          edit.version,
        );
      if (!result.changes)
        throw new AccessError(409, "Case unavailable or already reviewed. Refresh for the latest decision.");
      this.audit(user, profile, edit.status, edit.id + " · " + edit.owner + " · " + edit.note);
    });
  }
  log(user: Person, profile: string, action: string, detail: string) {
    this.audit(user, profile, action, detail);
  }
  outcomes(workspace: string, profile: string) {
    return listOutcomes(this.db, workspace, profile);
  }
  importOutcomes(user: Person, profile: string, input: unknown) {
    const request = importRequest.parse(input);
    const rows = parseOrders(request.csv);
    return this.tx(() => {
      const result = reconcileOrders(this.db, user, profile, rows, request);
      const changes = result.changes;
      if (request.commit && changes && changes.inserted + changes.updated > 0) {
        this.audit(
          user,
          profile,
          "orders-import",
          changes.inserted + " added · " + changes.updated + " updated · " + changes.unchanged + " unchanged",
        );
      }
      return result;
    });
  }
  list(workspace: string, profile: string) {
    const cases = this.db
      .prepare(
        "SELECT evidence,review,version FROM cases WHERE workspace=? AND profile=? ORDER BY created DESC,id",
      )
      .all(workspace, profile)
      .map((row) => {
        const review = row.review ? JSON.parse(String(row.review)) : { status: "open", note: "", owner: "" };
        if (review.status === "snoozed" && Date.parse(review.until) <= Date.now()) review.status = "open";
        return { ...JSON.parse(String(row.evidence)), review, version: Number(row.version) };
      });
    const revisions = this.db
      .prepare("SELECT id FROM revisions WHERE workspace=? AND profile=? ORDER BY id DESC")
      .all(workspace, profile)
      .map((row) => this.revision(workspace, profile, Number(row.id)));
    const events = this.db
      .prepare(
        "SELECT actor,action,detail,created FROM events WHERE workspace=? AND profile=? ORDER BY seq DESC LIMIT 200",
      )
      .all(workspace, profile);
    return { ...this.settings(workspace, profile), cases, revisions, events };
  }
  expire(before: string) {
    return this.tx(() => {
      const cases = this.db.prepare("DELETE FROM cases WHERE created<?").run(before).changes;
      const events = this.db.prepare("DELETE FROM events WHERE created<?").run(before).changes;
      return { cases, events };
    });
  }
}
export const reviewPath = () => process.env.REVIEW_FILE ?? "data/review.sqlite";
let instance: ReviewStore | undefined;
export function reviewStore() {
  return (instance ??= new ReviewStore(reviewPath()));
}
