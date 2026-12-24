import { planBasket, validateBasketSettings } from "./basket-model.js?v=stress";
import { allocatedLines } from "./basket-export.js?v=stress";

const DAY = 86400000;
const day = (date) => Date.parse(date + "T00:00:00Z") / DAY;
const lastDay = day("9999-12-31");

function uncovered(item, unavailable) {
  // A cap can block the whole assignment even when every product has quotes.
  return (
    item.status === "unplanned" &&
    !item.lines.some((line) => !line.issues.length && !unavailable.has(line.supplier))
  );
}

function switched(first, next) {
  return Boolean(first.chosen && next.chosen && first.chosen.supplier !== next.chosen.supplier);
}

function summary(settings, result, base) {
  const unavailable = new Set(settings.unavailable);
  let held = 0,
    missing = 0,
    changed = 0;
  for (const [index, item] of result.items.entries()) {
    if (item.status === "held") held++;
    if (uncovered(item, unavailable)) missing++;
    if (base && switched(base.result.items[index], item)) changed++;
  }
  const complete = !!result.plan && !held;
  const total = complete ? result.plan.total : null;
  const reference = base ? base.total : total;
  return {
    settings,
    complete,
    held,
    uncovered: missing,
    minimumLimit: held ? null : (result.frontier.find((p) => p.total !== null)?.limit ?? null),
    total,
    delta: total === null || reference === null ? null : total - reference,
    changed,
  };
}

function detail(rows, settings, base) {
  const result = planBasket(rows, settings);
  const info = summary(settings, result, base);
  const unavailable = new Set(settings.unavailable);
  const costs = allocatedLines(result, settings);
  const changes = [];
  // The same rows, currency and demand preserve source order, even for
  // held products without a SKU. Keep indices into the original planner.
  for (const [index, item] of result.items.entries()) {
    if (item.status === "excluded") continue;
    const original = base ? base.result.items[index] : item;
    const before = (base?.costs ?? costs)[index].plan?.total ?? null;
    const after = costs[index].plan?.total ?? null;
    changes.push({
      index,
      sku: item.sku,
      title: item.title,
      from: original.chosen?.supplier ?? null,
      to: item.chosen?.supplier ?? null,
      before,
      after,
      // A held product can redistribute delivery across the remaining order.
      // Report a cost difference only when both baskets cover identical demand.
      delta: info.delta === null ? null : after - before,
      changed: switched(original, item),
      uncovered: uncovered(item, unavailable),
    });
  }
  return { ...info, result, changes };
}

function sameOverrides(a, b, key, field) {
  if (a.length !== b.length) return false;
  const values = new Map(a.map((entry) => [entry[key], entry[field]]));
  return b.every((entry) => values.get(entry[key]) === entry[field]);
}

// Both arguments are full settings. A trial can restore suppliers by omitting
// unavailable, including when the original plan had exclusions.
export function compareBasket(rows, settings, trialSettings) {
  const rules = validateBasketSettings(settings);
  const trial = validateBasketSettings(trialSettings);
  if (
    rules.currency !== trial.currency ||
    rules.maxAge !== trial.maxAge ||
    rules.quantity !== trial.quantity ||
    !sameOverrides(rules.quantities, trial.quantities, "sku", "quantity") ||
    !sameOverrides(rules.fees, trial.fees, "supplier", "amount")
  )
    throw new Error("Change only the review date, supplier limit or unavailable suppliers in a trial.");
  const result = planBasket(rows, rules);
  const base = { ...summary(rules, result), result, costs: allocatedLines(result, rules) };
  return detail(rows, trial, base);
}

// Review date only affects eligibility at observation or the day after the
// last valid day. Reuse a summary between those boundaries. Include future
// and held quotes since a later observation can make them usable again.
function boundaries(items, maxAge) {
  const dates = new Set();
  for (const item of items) {
    if (item.status === "excluded") continue;
    for (const line of item.lines) {
      const start = day(line.observed);
      const end = Math.min(start + maxAge, day(line.expires));
      if (start <= end) {
        dates.add(start);
        dates.add(end + 1);
      }
    }
  }
  return dates;
}

export function stressBasket(rows, settings) {
  const rules = validateBasketSettings(settings);
  const base = detail(rows, rules);
  const orders = [...(base.result.plan?.orders ?? [])];
  const outages = orders
    .sort((a, b) => b.total - a.total)
    .map(({ supplier }) => {
      const trial = { ...rules, unavailable: [...(rules.unavailable ?? []), supplier] };
      return { supplier, ...summary(trial, planBasket(rows, trial), base) };
    });

  const delays = [];
  const start = day(rules.asOf);
  const dates = boundaries(base.result.items, rules.maxAge);
  let previous = summary(rules, base.result);
  for (let days = 1; days <= 14 && start + days <= lastDay; days++) {
    const trial = { ...rules, asOf: new Date((start + days) * DAY).toISOString().slice(0, 10) };
    if (dates.has(start + days)) previous = summary(trial, planBasket(rows, trial), base);
    delays.push({ ...previous, settings: trial, days });
  }
  return { base, outages, delays };
}
