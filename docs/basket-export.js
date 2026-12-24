import { calculateOutcome } from "./landed-cost.js";
import { csvCell } from "./watch-model.js";
import { draftFiles } from "./supply-draft.js";
import { validateBasketSettings } from "./basket-model.js?v=stress";

function totals(value) {
  if (!value) return null;
  const { goods, freight, total, orders } = value;
  return { goods, freight, total, suppliers: orders.length };
}

// Allow-list report fields. Even the settings can contain private supplier
// names and SKU codes, so never copy a complete input or order into JSON.
export function basketReport(result, settings) {
  const { items, ignored, base, plan, saving, frontier } = result;
  const { asOf, maxAge, currency, quantity, limit, unavailable } = validateBasketSettings(settings);
  const count = (code) => items.filter((item) => item.status === code).length;
  const excluded = count("excluded");
  return {
    version: 1,
    moneyUnit: "minor",
    asOf,
    maxAge,
    currency,
    quantity,
    limit,
    ...(unavailable ? { unavailable: unavailable.length } : {}),
    requested: items.length - excluded,
    held: count("held"),
    excluded,
    ignored,
    switched: count("switch"),
    kept: count("keep"),
    unplanned: count("unplanned"),
    base: totals(base),
    plan: totals(plan),
    saving,
    frontier: frontier.map(({ limit, total, suppliers }) => ({ limit, total, suppliers })),
  };
}

function check(condition) {
  if (!condition) throw new Error("Basket totals or terms have changed. Recalculate the plan.");
}

// Floor each share, then give one minor unit to the largest remainders.
// SKU order makes equal remainders stable across imports of reordered data.
// Products with zero merchandise share equally when the full order is free.
function splitFee(lines, fee, goods) {
  const denominator = BigInt(goods || lines.length);
  let remaining = fee;
  for (const line of lines) {
    const numerator = BigInt(fee) * BigInt(goods ? line.goods : 1);
    line.freight = Number(numerator / denominator);
    line.remainder = numerator % denominator;
    remaining -= line.freight;
  }
  lines.sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    return a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0;
  });
  for (let i = 0; i < remaining; i++) lines[i].freight++;
}

// Calculate both sets of allocations before separating the output by vendor.
// A baseline supplier can contribute products to several different drafts.
function allocate(items, side, totals, fees) {
  const costs = items.map(() => null);
  const orders = new Map();
  items.forEach((item, index) => {
    if (item.status === "excluded" || item.status === "held") return;
    if (side === "chosen" && item.status === "unplanned") return;
    const line = item[side];
    check(line && !line.issues.length);
    const { supplier, packs, price, freight } = line;
    if (!orders.has(supplier)) orders.set(supplier, []);
    orders.get(supplier).push({ index, sku: item.sku, goods: packs * price, freight });
  });
  if (!totals) {
    check(!orders.size);
    return costs;
  }
  check(orders.size === totals.orders.length);
  let merchandise = 0,
    delivery = 0;
  for (const order of totals.orders) {
    const lines = orders.get(order.supplier);
    check(lines?.length === order.count);
    const goods = lines.reduce((sum, l) => sum + l.goods, 0);
    if (fees.has(order.supplier)) splitFee(lines, fees.get(order.supplier), goods);
    const freight = lines.reduce((sum, l) => sum + l.freight, 0);
    check(goods === order.goods && freight === order.freight && goods + freight === order.total);
    for (const { index, goods, freight } of lines) {
      check(Number.isSafeInteger(freight) && freight >= 0);
      costs[index] = { goods, freight, total: goods + freight };
    }
    merchandise += goods;
    delivery += freight;
  }
  check(
    merchandise === totals.goods && delivery === totals.freight && merchandise + delivery === totals.total,
  );
  return costs;
}

export function allocatedLines(result, settings) {
  const fees = new Map((settings.fees ?? []).map(({ supplier, amount }) => [supplier.trim(), amount]));
  const base = allocate(result.items, "current", result.base, fees);
  const plan = allocate(result.items, "chosen", result.plan, fees);
  return base.map((cost, i) => ({
    base: cost,
    plan: plan[i],
    saving: cost && plan[i] ? cost.total - plan[i].total : null,
  }));
}

function amount(minor) {
  if (minor == null) return "";
  check(Number.isSafeInteger(minor));
  const n = Math.abs(minor);
  return (minor < 0 ? "-" : "") + Math.floor(n / 100) + "." + String(n % 100).padStart(2, "0");
}

function reviewSide(line, cost) {
  return [
    line?.row,
    line?.supplier,
    line?.pack,
    cost ? line.packs : null,
    amount(line?.price),
    amount(cost?.goods),
    amount(cost?.freight),
    amount(cost?.total),
  ];
}

export function basketCsv(result, settings) {
  const { currency } = validateBasketSettings(settings);
  const headings = ["Row", "Supplier", "Pack", "Packs", "Unit", "Goods", "Freight", "Total"];
  const header = [
    "SKU",
    "Title",
    "Variant",
    "Currency",
    "Quantity",
    "Decision",
    ...headings.map((k) => "Current" + k),
    ...headings.map((k) => "Chosen" + k),
    "Saving",
    "Reasons",
  ];
  const costs = allocatedLines(result, settings);
  const records = result.items.map((item, i) => {
    const { base, plan, saving } = costs[i];
    const reasons = new Set([...item.issues, ...(item.current?.issues ?? [])]);
    const fields = [
      item.sku,
      item.title,
      item.variant,
      currency,
      item.quantity,
      item.status,
      ...reviewSide(item.current, base),
      ...reviewSide(item.chosen, plan),
    ].map((v) => csvCell(v ?? ""));
    // Only amount(), fed by exact integers, can produce this signed value.
    // Keep negative savings numeric even in spreadsheet programs.
    fields.push('"' + amount(saving) + '"', csvCell([...reasons].join(" ")));
    return fields.join(",");
  });
  return [header.map(csvCell).join(","), ...records].join("\r\n") + "\r\n";
}

function ledgerLabel(value, field, max) {
  if (!value || value.length > max || /[\p{Cc}\p{Cs}]/u.test(value))
    throw new Error("Check " + field + ". Use plain text up to " + max + " characters.");
  if (csvCell(value).startsWith("\"'") && !value.startsWith("'"))
    throw new Error("Check " + field + ". A spreadsheet may read the first character as a formula.");
}

function quote(line, costs) {
  return {
    product: line.sku,
    currency: line.currency,
    unit: line.price,
    pack: line.pack,
    freight: costs.freight,
    available: true,
  };
}

export function basketOrders(result, settings, sample = false) {
  if (!result.plan || result.items.some((i) => i.status === "held" || i.status === "unplanned"))
    throw new Error("Resolve held products and choose a feasible supplier limit before exporting orders.");
  const rules = validateBasketSettings(settings);
  const demand = new Map(rules.quantities.map((q) => [q.sku, q.quantity]));
  check(result.plan.orders.length <= rules.limit && result.base.total - result.plan.total === result.saving);
  const costs = allocatedLines(result, rules);
  const buckets = new Map();
  const seen = new Set();
  result.items.forEach((item, i) => {
    check(item.quantity === (demand.get(item.sku) ?? rules.quantity));
    if (item.status === "excluded") return;
    const { current, chosen, sku, variant, quantity } = item;
    const { base, plan, saving } = costs[i];
    ledgerLabel(sku, "SKU in data row " + current.row, 100);
    check(!seen.has(sku));
    seen.add(sku);
    const title = [
      sample ? "Sample" : "",
      item.title || sku,
      variant,
      current.supplier + " → " + chosen.supplier,
    ]
      .filter(Boolean)
      .join(" · ");
    ledgerLabel(title, "combined title in data row " + current.row, 400);
    const outcome = calculateOutcome({
      quantity,
      baseline: quote(current, base),
      offer: quote(chosen, plan),
    });
    check(
      current.role === "current" &&
        !rules.unavailable?.includes(chosen.supplier) &&
        (item.status === "keep" ? chosen.row === current.row : chosen.role === "offer") &&
        current.sku === sku &&
        current.variant === variant &&
        chosen.variant === variant &&
        outcome.currency === rules.currency &&
        outcome.status === "estimated" &&
        outcome.baselinePacks === current.packs &&
        outcome.offerPacks === chosen.packs &&
        outcome.baselineTotal === base.total &&
        outcome.offerTotal === plan.total &&
        outcome.estimated === saving,
    );
    const fields = [
      sku,
      1,
      "",
      title,
      sku,
      quantity,
      rules.currency,
      amount(current.price),
      current.pack,
      amount(base.freight),
      amount(chosen.price),
      chosen.pack,
      amount(plan.freight),
      "",
      "",
      "No",
    ];
    const supplier = chosen.supplier;
    if (!buckets.has(supplier)) buckets.set(supplier, { supplier, lines: [] });
    buckets.get(supplier).lines.push({
      sku,
      supplier,
      currency: rules.currency,
      title,
      quantity,
      packs: chosen.packs,
      pack: chosen.pack,
      planned: plan.total,
      baseline: base.total,
      saving,
      fields,
    });
  });
  return [...buckets.values()];
}

export function orderFiles(lines, source, order) {
  if (!lines.length) throw new Error("Select a supplier order.");
  const { supplier, currency } = lines[0];
  const seen = new Set();
  for (const line of lines) {
    if (line.supplier !== supplier || line.currency !== currency)
      throw new Error("Each order needs one supplier and one currency.");
    if (seen.has(line.sku)) throw new Error("Duplicate SKU in the draft order.");
    seen.add(line.sku);
  }
  return draftFiles(lines, source, order);
}
