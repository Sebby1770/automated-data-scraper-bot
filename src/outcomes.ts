import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { parse } from "csv-parse/sync";
import { z } from "zod";
import { calculateOutcome, parseMoney, type Outcome, type OutcomeInput } from "../docs/landed-cost.js";
import { AccessError, type DashboardUser } from "./access.js";
import { stableHash } from "./utils/hash.js";

type Actor = Pick<DashboardUser, "name" | "workspace">;

interface OrderRow {
  source: string;
  order: string;
  line: string;
  revision: number;
  caseId: string;
  title: string;
  invoice: string;
  input: OutcomeInput;
}

export interface PurchaseVersion extends OrderRow {
  result: Outcome;
  actor: string;
  created: string;
}

export interface PurchaseLine extends PurchaseVersion {
  history: PurchaseVersion[];
}

export interface CurrencyTotal {
  currency: string;
  estimated: number;
  verified: number;
  estimatedCount: number;
  verifiedCount: number;
  heldCount: number;
  cancelledCount: number;
}

export interface OutcomeReport {
  lines: PurchaseLine[];
  totals: CurrencyTotal[];
  changes?: { inserted: number; updated: number; unchanged: number };
  staged?: PurchaseVersion[];
  previewHash?: string;
}

export const importRequest = z
  .object({
    csv: z
      .string()
      .min(1)
      .refine((text) => Buffer.byteLength(text, "utf8") <= 96 * 1024, "Import up to 96 KiB at a time."),
    commit: z.boolean(),
    previewHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()
  .refine((v) => !v.commit || v.previewHash, "Preview the order file before importing it.");

const required = [
  "Source",
  "Order",
  "Line",
  "Revision",
  "CaseID",
  "Title",
  "Product",
  "Quantity",
  "Currency",
  "BaselineUnit",
  "BaselinePack",
  "BaselineFreight",
  "OfferUnit",
  "OfferPack",
  "OfferFreight",
  "Invoice",
  "InvoiceTotal",
  "Cancelled",
];
const allowed = new Set([
  ...required,
  "OfferProduct",
  "OfferCurrency",
  "BaselineAvailable",
  "OfferAvailable",
]);

function invalid(row: number, issue: string): never {
  throw new AccessError(400, "CSV row " + row + " · " + issue);
}

function parseRow(fields: Record<string, string>, row: number): OrderRow {
  function label(key: string, optional = false, limit = 100) {
    const value = fields[key]?.trim() ?? "";
    if ((!value && !optional) || value.length > limit || /[\p{Cc}]/u.test(value)) {
      invalid(row, "Check " + key + ". Use plain text up to " + limit + " characters.");
    }
    return value;
  }
  function integer(key: string) {
    const value = label(key);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
      invalid(row, key + " must be a positive whole number.");
    }
    return Number(value);
  }
  function price(key: string) {
    const value = label(key, true);
    if (!value) return null;
    const amount = parseMoney(value);
    if (amount === null) invalid(row, key + " must be nonnegative with up to two decimal places.");
    return amount;
  }
  function flag(key: string) {
    if (fields[key] === undefined) return true;
    const value = label(key).toLowerCase();
    if (value !== "yes" && value !== "no") invalid(row, "Use Yes or No for " + key + ".");
    return value === "yes";
  }

  const currency = label("Currency").toUpperCase();
  if (!["AUD", "GBP", "EUR", "USD"].includes(currency)) invalid(row, "Use AUD, GBP, EUR or USD.");
  const product = label("Product");
  const invoice = label("Invoice", true);
  const invoiceTotal = price("InvoiceTotal");
  if (Boolean(invoice) !== (invoiceTotal !== null)) {
    invalid(row, "Provide both Invoice and InvoiceTotal or leave both blank.");
  }
  return {
    source: label("Source"),
    order: label("Order"),
    line: label("Line"),
    revision: integer("Revision"),
    caseId: label("CaseID", true, 200),
    title: label("Title", false, 400),
    invoice,
    input: {
      quantity: integer("Quantity"),
      baseline: {
        product,
        currency,
        unit: price("BaselineUnit"),
        pack: integer("BaselinePack"),
        freight: price("BaselineFreight"),
        available: flag("BaselineAvailable"),
      },
      offer: {
        product: label("OfferProduct", true) || product,
        currency: label("OfferCurrency", true).toUpperCase() || currency,
        unit: price("OfferUnit"),
        pack: integer("OfferPack"),
        freight: price("OfferFreight"),
        available: flag("OfferAvailable"),
      },
      invoiceTotal,
      cancelled: flag("Cancelled"),
    },
  };
}

export function parseOrders(csv: string): OrderRow[] {
  let records: string[][];
  try {
    records = parse(csv, { bom: true, skip_empty_lines: true, trim: true, max_record_size: 8192 });
  } catch {
    throw new AccessError(400, "Check CSV quotes, column counts and record length.");
  }
  const headers = records.shift() ?? [];
  if (
    headers.length !== new Set(headers).size ||
    headers.some((name) => !allowed.has(name)) ||
    required.some((name) => !headers.includes(name))
  ) {
    throw new AccessError(400, "Check the order template. Column names must be complete, known and unique.");
  }
  if (!records.length || records.length > 500)
    throw new AccessError(400, "Import between 1 and 500 order rows.");
  return records.map((cells, i) => parseRow(Object.fromEntries(headers.map((h, j) => [h, cells[j]])), i + 2));
}

// An append-only revision is also the audit record. Keep the exact calculation
// as it appeared on import, even if the engine changes in a later release.
export const outcomeSchema =
  "CREATE TABLE IF NOT EXISTS purchase_versions (" +
  "workspace TEXT NOT NULL, profile TEXT NOT NULL, source TEXT NOT NULL, purchase_order TEXT NOT NULL, " +
  "line_id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, " +
  "PRIMARY KEY(workspace,profile,source,purchase_order,line_id,revision));";

function lineKey(row: OrderRow) {
  return JSON.stringify([row.source, row.order, row.line]);
}

function loadLines(db: DatabaseSync, workspace: string, profile: string) {
  const lines = new Map<string, PurchaseLine>();
  const versions = db
    .prepare("SELECT payload FROM purchase_versions WHERE workspace=? AND profile=? ORDER BY rowid DESC")
    .iterate(workspace, profile);
  for (const row of versions) {
    const version: PurchaseVersion = JSON.parse(String(row.payload));
    const key = lineKey(version);
    const line = lines.get(key);
    if (line) line.history.push(version);
    else lines.set(key, { ...version, history: [] });
  }
  return lines;
}

function report(records: Map<string, PurchaseLine>): OutcomeReport {
  const lines = [...records.values()].sort(
    (a, b) => b.created.localeCompare(a.created) || lineKey(a).localeCompare(lineKey(b)),
  );
  const groups = new Map<string, CurrencyTotal>();
  for (const { input, result } of lines) {
    // A mismatched pair is held in the baseline currency and adds no money.
    const currency = input.baseline.currency;
    const total = groups.get(currency) ?? {
      currency,
      estimated: 0,
      verified: 0,
      estimatedCount: 0,
      verifiedCount: 0,
      heldCount: 0,
      cancelledCount: 0,
    };
    if (result.status === "verified") {
      total.verified += result.verified!;
      total.verifiedCount++;
    } else if (result.status === "estimated") {
      total.estimated += result.estimated!;
      total.estimatedCount++;
    } else if (result.status === "held") total.heldCount++;
    else total.cancelledCount++;
    if (!Number.isSafeInteger(total.verified) || !Number.isSafeInteger(total.estimated)) {
      throw new AccessError(400, "Order totals exceed the supported range.");
    }
    groups.set(currency, total);
  }
  return { lines, totals: [...groups.values()].sort((a, b) => a.currency.localeCompare(b.currency)) };
}

export function listOutcomes(db: DatabaseSync, workspace: string, profile: string) {
  return report(loadLines(db, workspace, profile));
}

function sameRevision(stored: PurchaseVersion, row: OrderRow) {
  return (
    stored.invoice === row.invoice &&
    stored.title === row.title &&
    stored.caseId === row.caseId &&
    isDeepStrictEqual(stored.input, row.input)
  );
}

function checkRevision(previous: PurchaseLine | undefined, row: OrderRow, position: number) {
  const expected = (previous?.revision ?? 0) + 1;
  if (row.revision !== expected) {
    throw new AccessError(
      409,
      "CSV row " + position + " · Expected revision " + expected + " for this order line.",
    );
  }
  if (!previous) return;
  if (previous.input.cancelled) throw new AccessError(409, "A cancelled order line cannot be reopened.");
  if (previous.invoice && !row.invoice && !row.input.cancelled) {
    throw new AccessError(409, "Correct the invoice or cancel the order line explicitly.");
  }
  // A cost completion is a separate revision from any invoice change.
  // An imported invoice may arrive before its freight evidence.
  const expectedInput = structuredClone(previous.input);
  expectedInput.cancelled = row.input.cancelled;
  expectedInput.invoiceTotal = row.input.invoiceTotal;
  if (previous.invoice === row.invoice && previous.input.invoiceTotal === row.input.invoiceTotal) {
    for (const key of ["baseline", "offer"] as const) {
      expectedInput[key].unit ??= row.input[key].unit;
      expectedInput[key].freight ??= row.input[key].freight;
    }
  }
  if (
    previous.caseId !== row.caseId ||
    previous.title !== row.title ||
    !isDeepStrictEqual(expectedInput, row.input)
  ) {
    throw new AccessError(
      409,
      "CSV row " + position + " · The original quote, quantity and case are frozen.",
    );
  }
}

// Called inside ReviewStore's BEGIN IMMEDIATE transaction. No writes happen
// until every row and the complete projected report have passed validation.
export function reconcileOrders(
  db: DatabaseSync,
  actor: Actor,
  profile: string,
  rows: OrderRow[],
  request: z.infer<typeof importRequest>,
): OutcomeReport {
  const lines = loadLines(db, actor.workspace, profile);
  const current = [...lines.values()].map((row) => [lineKey(row), row.revision]);
  const changes = { inserted: 0, updated: 0, unchanged: 0 };
  const caseQuery = db.prepare("SELECT 1 FROM cases WHERE workspace=? AND profile=? AND id=?");
  const added: PurchaseVersion[] = [];
  const created = new Date().toISOString();
  for (const [i, row] of rows.entries()) {
    const key = lineKey(row);
    const previous = lines.get(key);
    if (previous && previous.revision >= row.revision) {
      const old =
        previous.revision === row.revision
          ? previous
          : previous.history.find((v) => v.revision === row.revision);
      if (!old || !sameRevision(old, row)) {
        throw new AccessError(409, "CSV row " + (i + 2) + " · This revision already has different evidence.");
      }
      changes.unchanged++;
      continue;
    }
    checkRevision(previous, row, i + 2);
    if (!previous && row.caseId && !caseQuery.get(actor.workspace, profile, row.caseId)) {
      invalid(i + 2, "Choose an existing case from this inbox or leave CaseID blank.");
    }
    const version = { ...row, result: calculateOutcome(row.input), actor: actor.name, created };
    const history: PurchaseVersion[] = [];
    if (previous) {
      const { history: older, ...last } = previous;
      history.push(last, ...older);
      changes.updated++;
    } else changes.inserted++;
    lines.delete(key);
    lines.set(key, { ...version, history });
    added.push(version);
  }
  // A received-but-unacknowledged commit can be submitted again. An exact
  // replay has no effect, even when the original preview is now stale.
  const previewHash = stableHash([actor.workspace, actor.name, profile, current, rows]);
  if (request.commit && added.length && request.previewHash !== previewHash) {
    throw new AccessError(409, "The report or file changed. Preview the import again.");
  }
  const result = report(lines);
  if (request.commit && added.length) {
    const put = db.prepare(
      "INSERT INTO purchase_versions(workspace,profile,source,purchase_order,line_id,revision,payload) VALUES(?,?,?,?,?,?,?)",
    );
    for (const row of added)
      put.run(actor.workspace, profile, row.source, row.order, row.line, row.revision, JSON.stringify(row));
  }
  return { ...result, changes, previewHash, staged: request.commit ? undefined : added };
}
