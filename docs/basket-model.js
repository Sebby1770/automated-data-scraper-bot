import { MAX_QUOTE_TOTAL, rankSupply, validateSupplyRules } from "./supply-model.js?v=basket";
import { MAX_SNAPSHOT_ROWS } from "./snapshot-model.js";

export const MAX_BASKET_FEE = MAX_QUOTE_TOTAL;
const MAX_SUPPLIERS = 10;
const currencies = new Set(["AUD", "GBP", "EUR", "USD"]);
const clean = (v) => (typeof v === "string" ? v.trim() : "");

function overrides(entries, key, field, limit, maximum) {
  if (!Array.isArray(entries) || entries.length > limit)
    throw new Error("Use at most " + limit + " overrides for " + key + ".");
  const seen = new Set();
  const normalized = [];
  for (const entry of entries) {
    const name = clean(entry?.[key]);
    if (!name || seen.has(name)) throw new Error("Each override needs a unique, nonblank " + key + ".");
    seen.add(name);
    const value = entry[field];
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum)
      throw new Error("Set the " + field + " override to a whole number between 0 and " + maximum + ".");
    normalized.push({ [key]: name, [field]: value });
  }
  return normalized;
}

export function validateBasketSettings(settings) {
  const {
    asOf,
    maxAge,
    currency,
    quantity,
    quantities = [],
    fees = [],
    limit = MAX_SUPPLIERS,
    unavailable = [],
  } = settings ?? {};
  validateSupplyRules({ asOf, maxAge, quantity });
  const code = clean(currency).toUpperCase();
  if (!currencies.has(code)) throw new Error("Choose AUD, GBP, EUR or USD.");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SUPPLIERS)
    throw new Error("Choose a supplier limit from 1 to 10.");
  if (!Array.isArray(unavailable) || unavailable.length > MAX_SUPPLIERS)
    throw new Error("Supply a list of up to 10 unavailable suppliers.");
  const names = Array.from(unavailable, clean);
  if (names.includes("") || new Set(names).size !== names.length)
    throw new Error("Use a unique, nonblank name for each unavailable supplier.");
  return {
    asOf,
    maxAge,
    currency: code,
    quantity,
    limit,
    quantities: overrides(quantities, "sku", "quantity", MAX_SNAPSHOT_ROWS, 10000),
    fees: overrides(fees, "supplier", "amount", MAX_SUPPLIERS, MAX_BASKET_FEE),
    ...(names.length ? { unavailable: names } : {}),
  };
}

function totalFor(items, field, fees) {
  const buckets = new Map();
  let goods = 0,
    freight = 0;
  for (const item of items) {
    const line = item[field];
    const { supplier } = line;
    const order = buckets.get(supplier) ?? { supplier, goods: 0, freight: 0, total: 0, count: 0 };
    const cost = line.packs * line.price;
    const delivery = fees.has(supplier) ? (order.count === 0 ? fees.get(supplier) : 0) : line.freight;
    order.goods += cost;
    order.freight += delivery;
    order.count++;
    order.total = order.goods + order.freight;
    buckets.set(supplier, order);
    goods += cost;
    freight += delivery;
  }
  return { goods, freight, total: goods + freight, orders: [...buckets.values()] };
}

function better(cost, changes, incumbent) {
  return !incumbent || cost < incumbent.total || (cost === incumbent.total && changes < incumbent.changes);
}

// One bit per supplier. For a given used set, later purchases have the same
// remaining fixed charges no matter which earlier lines incurred them. Keep
// only the cheapest prefix for each set, preferring fewer switches on ties.
function optimize(active, suppliers, fees, limit, unavailable) {
  // Keep the full cap curve and original quote rows for comparison. Only
  // suppliers who can take an order need bits in the assignment table.
  const available = suppliers.filter((name) => !unavailable.has(name));
  const bits = new Map(available.map((name, i) => [name, 1 << i]));
  const width = 1 << available.length;
  const previous = new Uint16Array(width * active.length);
  const picks = new Uint16Array(width * active.length);
  let states = new Map([[0, { total: 0, changes: 0 }]]);
  for (const [i, item] of active.entries()) {
    const next = new Map();
    const choices = item.lines
      .map((line, index) => ({
        line,
        index,
        bit: bits.get(line.supplier),
        fee: fees.get(line.supplier) ?? 0,
      }))
      .filter(({ line, bit }) => bit !== undefined && !line.issues.length)
      .sort((a, b) => a.line.row - b.line.row);
    for (const [mask, state] of states) {
      for (const { line, index, bit, fee } of choices) {
        const combined = mask | bit;
        const total = state.total + line.total + (mask & bit ? 0 : fee);
        const changes = state.changes + (line === item.current ? 0 : 1);
        if (!better(total, changes, next.get(combined))) continue;
        next.set(combined, { total, changes });
        previous[i * width + combined] = mask;
        picks[i * width + combined] = index;
      }
    }
    states = next;
    if (!states.size) break;
  }

  // First find the best assignment for each exact supplier count. Carry
  // cheaper assignments forward, so a higher limit never forces a new order.
  const exact = [];
  for (const [mask, state] of states) {
    if (!mask) continue;
    let count = 0;
    for (let bits = mask; bits; bits &= bits - 1) count++;
    if (better(state.total, state.changes, exact[count])) exact[count] = { ...state, mask, count };
  }
  let best, selected;
  const frontier = suppliers.map((_, i) => {
    const cap = i + 1;
    const candidate = exact[cap];
    if (candidate && better(candidate.total, candidate.changes, best)) best = candidate;
    if (cap <= limit) selected = best;
    return { limit: cap, total: best?.total ?? null, suppliers: best?.count ?? null };
  });
  if (selected) {
    let mask = selected.mask;
    for (let i = active.length - 1; i >= 0; i--) {
      const item = active[i];
      const pos = i * width + mask;
      item.chosen = item.lines[picks[pos]];
      item.status = item.chosen === item.current ? "keep" : "switch";
      mask = previous[pos];
    }
  }
  return { frontier, plan: selected ? totalFor(active, "chosen", fees) : null };
}

export function planBasket(rows, settings) {
  const rules = validateBasketSettings(settings);
  const { currency, quantity, limit } = rules;
  const quantities = new Map(rules.quantities.map((o) => [o.sku, o.quantity]));
  const fees = new Map(rules.fees.map((o) => [o.supplier, o.amount]));
  const { groups } = rankSupply(rows, rules, { currency, quantities, fees });
  const items = [];
  for (const group of groups) {
    if (currencies.has(group.currency) && group.currency !== currency) continue;
    const { sku, title, variant, current, lines } = group;
    const units = quantities.get(sku) ?? quantity;
    // A healthy current quote can fill a line even without an alternative.
    const valid = sku && current && !current.issues.length;
    const status = !units ? "excluded" : valid ? "unplanned" : "held";
    items.push({
      sku,
      title,
      variant,
      quantity: units,
      current,
      lines,
      chosen: null,
      status,
      issues: status === "held" ? group.issues : [],
    });
  }
  const skus = new Set(items.map((item) => item.sku));
  if (rules.quantities.some((o) => !skus.has(o.sku)))
    throw new Error("A quantity override does not match a SKU in this basket.");
  // Recover stable source order even as changing quantities reorders quotes.
  const scoped = items
    .flatMap((item) => item.lines)
    .filter((line) => line.supplier && line.currency === currency)
    .sort((a, b) => a.row - b.row);
  const suppliers = [...new Set(scoped.map((line) => line.supplier))];
  if (suppliers.length > MAX_SUPPLIERS)
    throw new Error("Choose a file with at most 10 suppliers in the selected currency.");
  if (rules.fees.some((o) => !suppliers.includes(o.supplier)))
    throw new Error("A fee override does not match a supplier in this basket.");
  const unavailable = new Set(rules.unavailable);
  for (const name of unavailable)
    if (!suppliers.includes(name)) throw new Error("An unavailable supplier does not match this basket.");
  const active = items.filter((item) => item.status === "unplanned");
  // Unavailability affects new orders only. Retain the full current basket
  // as the reference even when a current supplier cannot take a new order.
  const base = active.length ? totalFor(active, "current", fees) : null;
  const { frontier, plan } = optimize(active, suppliers, fees, limit, unavailable);
  return {
    items,
    suppliers,
    ignored: groups.length - items.length,
    base,
    plan,
    saving: plan ? base.total - plan.total : null,
    frontier,
  };
}
