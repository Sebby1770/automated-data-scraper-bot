import { parseMoney, quoteCost } from "./landed-cost.js?v=supply";
import { MAX_SNAPSHOT_ROWS } from "./snapshot-model.js";

// Even the largest supported catalogue must sum to an exact number of cents.
export const MAX_QUOTE_TOTAL = Math.floor(Number.MAX_SAFE_INTEGER / MAX_SNAPSHOT_ROWS);
const clean = (v) => (typeof v === "string" ? v.trim() : "");

function whole(text) {
  const n = /^\d+$/.test(text) ? Number(text) : NaN;
  return Number.isSafeInteger(n) ? n : null;
}

function day(date) {
  if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) || date.startsWith("0000")) return null;
  const ms = Date.parse(date + "T00:00:00Z");
  // Reject normalised dates such as a leap day in the wrong year.
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return null;
  return ms / 86400000;
}

function checkDates(line, today, maxAge) {
  const seen = day(line.observed);
  const expiry = day(line.expires);
  if (seen === null) line.issues.push("Use a valid observation date in YYYY-MM-DD.");
  else if (seen > today) line.issues.push("Observation is in the future.");
  else if (today - seen > maxAge) line.issues.push("Quote is older than the age limit.");
  if (expiry === null) line.issues.push("Use a valid expiry date in YYYY-MM-DD.");
  else if (expiry < today) line.issues.push("Quote has expired.");
  else if (seen !== null && expiry < seen) line.issues.push("Expiry precedes observation.");
}

function readLine(input, row, quantity, today, maxAge, basket) {
  const line = {
    row,
    sku: clean(input?.sku),
    title: clean(input?.title),
    variant: clean(input?.variant),
    supplier: clean(input?.supplier),
    currency: clean(input?.currency).toUpperCase(),
    role: clean(input?.role).toLowerCase(),
    pack: whole(clean(input?.pack)) || null,
    stock: whole(clean(input?.stock)),
    price: parseMoney(input?.price),
    freight: parseMoney(input?.freight),
    observed: clean(input?.observed),
    expires: clean(input?.expires),
    packs: null,
    total: null,
    issues: [],
  };
  if (!line.sku) line.issues.push("Missing SKU.");
  if (!line.supplier) line.issues.push("Missing supplier.");
  if (!line.variant) line.issues.push("Missing variant.");
  if (line.role !== "current" && line.role !== "offer")
    line.issues.push("Use current or offer for the role.");
  checkDates(line, today, maxAge);
  // The basket still shows excluded lines but never prices zero units.
  if (quantity === 0) return line;
  // Preserve the original freight evidence. An explicit order fee replaces
  // the freight on each line and is applied once by the basket planner.
  const fixed = basket?.currency === line.currency ? basket.fees.get(line.supplier) : undefined;
  const cost = quoteCost(
    {
      pack: line.pack,
      unit: line.price,
      freight: fixed === undefined ? line.freight : 0,
      currency: line.currency,
    },
    quantity,
  );
  line.issues.push(...cost.issues);
  line.packs = cost.packs;
  if (cost.total > MAX_QUOTE_TOTAL - (fixed ?? 0))
    line.issues.push("Delivered cost is too large to total safely.");
  else line.total = cost.total;

  if (line.stock === null) line.issues.push("Stock must be a nonnegative whole number of units.");
  else if (line.packs !== null && line.stock < line.packs * line.pack)
    line.issues.push("Insufficient stock for whole packs.");
  return line;
}

function order(a, b) {
  // Held quotes can refer to other variants or currencies. Do not sort by
  // their prices. Preserve input order among exclusions and equal quotes.
  if (a.issues.length && b.issues.length) return a.row - b.row;
  if (a.issues.length || b.issues.length) return a.issues.length ? 1 : -1;
  return a.total - b.total || a.row - b.row;
}

function rankSku(lines) {
  const suppliers = new Map();
  for (const line of lines) {
    const id = line.supplier.toLowerCase();
    suppliers.set(id, (suppliers.get(id) ?? 0) + 1);
  }
  const currents = lines.filter((line) => line.role === "current");
  const current = currents.length === 1 ? currents[0] : null;
  const result = {
    sku: lines[0].sku,
    title: current?.title || lines.find((l) => l.title)?.title || "",
    currency: current?.currency ?? "",
    variant: current?.variant ?? "",
    current,
    lines,
    winner: null,
    status: "held",
    saving: null,
    issues: [],
  };

  for (const line of lines) {
    if (line.supplier && suppliers.get(line.supplier.toLowerCase()) > 1)
      line.issues.push("Duplicate supplier for this SKU.");
    if (!current || line === current) continue;
    if (line.variant && current.variant && line.variant !== current.variant)
      line.issues.push("Variant differs from the current quote.");
    if (line.currency && current.currency && line.currency !== current.currency)
      line.issues.push("Currency differs from the current quote.");
  }

  if (!result.sku) result.issues.push("Missing SKU.");
  else if (!current)
    result.issues.push(currents.length ? "Multiple current quotes." : "Missing current quote.");
  else if (current.issues.length) result.issues.push("Current quote needs review.");
  if (result.issues.length) {
    // Without an unambiguous reference, no alternative can be ranked.
    for (const line of lines) {
      if (line !== current && !line.issues.includes(result.issues[0])) line.issues.push(result.issues[0]);
    }
    return result;
  }
  lines.sort(order);
  const winner = lines.find((line) => line.role === "offer" && !line.issues.length);
  if (!winner) {
    result.issues.push("No eligible alternative.");
    return result;
  }
  result.winner = winner;
  result.status = winner.total < current.total ? "switch" : "keep";
  result.saving = Math.max(0, current.total - winner.total);
  return result;
}

export function validateSupplyRules({ asOf, maxAge, quantity } = {}) {
  const today = day(asOf);
  if (today === null) throw new Error("Choose a valid review date in YYYY-MM-DD.");
  if (!Number.isInteger(maxAge) || maxAge < 0 || maxAge > 365)
    throw new Error("Use a whole number of days from 0 to 365.");
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000)
    throw new Error("Use a whole quantity from 1 to 10,000.");
  return today;
}

export function rankSupply(rows, rules, basket) {
  const today = validateSupplyRules(rules);
  const { quantity, maxAge } = rules;
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_SNAPSHOT_ROWS)
    throw new Error("Choose a file with 1 to 2,000 data rows.");
  const bySku = new Map();
  for (let i = 0; i < rows.length; i++) {
    const count = basket?.quantities.get(clean(rows[i]?.sku)) ?? quantity;
    const line = readLine(rows[i], i + 1, count, today, maxAge, basket);
    // Each missing identifier is a separate exception, never a product match.
    const key = line.sku || line.row;
    if (!bySku.has(key)) bySku.set(key, []);
    bySku.get(key).push(line);
  }
  return { groups: Array.from(bySku.values(), rankSku) };
}

export function supplySummary(groups) {
  const summary = { switch: 0, keep: 0, held: 0, excluded: 0, currencies: [] };
  const totals = new Map();
  for (const group of groups) {
    summary[group.status]++;
    summary.excluded += group.lines.filter((line) => line.issues.length > 0).length;
    if (group.status === "held") continue;
    const currency = group.currency;
    if (!totals.has(currency))
      totals.set(currency, { currency, count: 0, baseline: 0, planned: 0, saving: 0 });
    const bucket = totals.get(currency);
    bucket.count++;
    bucket.baseline += group.current.total;
    bucket.planned += group.status === "switch" ? group.winner.total : group.current.total;
    bucket.saving += group.saving;
  }
  summary.currencies = Array.from(totals.values());
  return summary;
}
