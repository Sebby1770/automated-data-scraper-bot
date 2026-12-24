import { csvCell } from "./watch-model.js";

// Size a budget for one additional outage at a time. A missing quote
// or an infeasible supplier limit cannot be resolved by more money.
export function outageBudget({ base, outages }) {
  if (!base.complete || !outages.length || outages.some((o) => !o.complete)) return null;
  return Math.max(base.total, ...outages.map((o) => o.total));
}

/**
 * Keep the aggregate report independent of the private scenario objects.
 * Even the settings can include product codes, supplier names and fees.
 * @param {ReturnType<import("./basket-stress.js").stressBasket>} stress
 * @param {number | null} [budget] Maximum delivered cost in minor units.
 */
export function stressReport(stress, budget = null) {
  if (budget !== null && (!Number.isSafeInteger(budget) || budget < 0))
    throw new Error("Use a nonnegative budget in whole minor units.");
  const { base, outages, delays } = stress;
  const { currency, asOf, maxAge, limit } = base.settings;
  function summary(scenario) {
    const { settings, complete, held, uncovered, minimumLimit, changed } = scenario;
    const total = complete ? scenario.total : null;
    return {
      asOf: settings.asOf,
      unavailable: settings.unavailable?.length ?? 0,
      complete,
      held,
      uncovered,
      minimumLimit,
      changed,
      total,
      delta: complete && base.complete ? scenario.delta : null,
      overBudget: budget === null || total === null ? null : total > budget,
    };
  }
  return {
    version: 1,
    moneyUnit: "minor",
    currency,
    asOf,
    maxAge,
    limit,
    budget,
    outageBudget: outageBudget(stress),
    requested: base.result.items.filter((item) => item.quantity > 0).length,
    base: summary(base),
    outages: outages.map((scenario, i) => ({ outage: i + 1, ...summary(scenario) })),
    delays: delays.map((scenario) => ({ days: scenario.days, ...summary(scenario) })),
  };
}

// Signed money cells contain only exact numeric values. Quoting a minus
// sign as text would prevent a spreadsheet from summing cost differences.
function amount(minor) {
  if (minor == null) return '""';
  if (!Number.isSafeInteger(minor)) throw new Error("Check scenario totals.");
  const n = Math.abs(minor);
  return '"' + (minor < 0 ? "-" : "") + Math.floor(n / 100) + "." + String(n % 100).padStart(2, "0") + '"';
}

/**
 * @param {ReturnType<import("./basket-stress.js").stressBasket>} stress
 * @param {number | null} [budget] Maximum delivered cost in minor units.
 */
export function stressCsv(stress, budget = null) {
  const report = stressReport(stress, budget);
  const header = [
    "Scenario",
    "NewlyUnavailableSupplier",
    "DelayDays",
    "AsOf",
    "Currency",
    "MaxAgeDays",
    "SupplierLimit",
    "UnavailableCount",
    "Requested",
    "Complete",
    "Held",
    "Uncovered",
    "MinimumLimit",
    "Changed",
    "Total",
    "Delta",
    "Budget",
    "OverBudget",
  ];
  const lines = [header.map(csvCell).join(",")];
  function append(type, row, supplier = "") {
    const cells = [
      type,
      supplier,
      row.days ?? 0,
      row.asOf,
      report.currency,
      report.maxAge,
      report.limit,
      row.unavailable,
      report.requested,
      row.complete,
      row.held,
      row.uncovered,
      row.minimumLimit ?? "",
      row.changed,
    ].map(csvCell);
    cells.push(amount(row.total), amount(row.delta), amount(budget), csvCell(row.overBudget ?? ""));
    lines.push(cells.join(","));
  }
  append("Base", report.base);
  report.outages.forEach((row, i) => append("Outage", row, stress.outages[i].supplier));
  for (const row of report.delays) append("Delay", row);
  return lines.join("\r\n") + "\r\n";
}
