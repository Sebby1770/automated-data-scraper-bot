import { csvCell } from "./watch-model.js";
import { rankSupply, supplySummary } from "./supply-model.js";

export function scenario(rows, rules) {
  const { groups } = rankSupply(rows, rules);
  return { rules, groups, summary: supplySummary(groups) };
}

// Only compare scenarios from the same immutable import. A group's position
// is fixed by its first source row even when missing SKUs must stay separate.
export function changesSince(previous, current) {
  const changes = new Set();
  const overlap = new Map();
  let held = 0,
    recovered = 0,
    suppliers = 0;
  for (const [i, group] of current.groups.entries()) {
    const before = previous.groups[i];
    // Losing a quote to a hold must not look like a reduction in spend.
    // Compare only matching groups eligible in both scenarios, per currency.
    if (before.status !== "held" && group.status !== "held") {
      const { currency } = group;
      const pair = overlap.get(currency) ?? { currency, count: 0, pinnedSaving: 0, currentSaving: 0 };
      pair.count++;
      pair.pinnedSaving += before.saving;
      pair.currentSaving += group.saving;
      overlap.set(currency, pair);
    }
    const different =
      before.status === "switch" && group.status === "switch" && before.winner.row !== group.winner.row;
    if (before.status === group.status && !different) continue;
    changes.add(i);
    if (group.status === "held") held++;
    if (before.status === "held") recovered++;
    if (different) suppliers++;
  }
  return { changes, held, recovered, suppliers, commonProducts: [...overlap.values()] };
}

export const shortlistGroups = (view, saved) =>
  view.groups.filter((g, i) => saved.has(i) && g.status === "switch");

export function summaryReport(view, pin, sample) {
  const totals = ({ rules, groups, summary }) => ({
    ...rules,
    rows: groups.reduce((n, g) => n + g.lines.length, 0),
    products: groups.length,
    ...summary,
  });
  const report = { version: 1, input: sample ? "sample" : "local", moneyUnit: "minor", ...totals(view) };
  if (pin) {
    const { changes, held, recovered, suppliers, commonProducts } = changesSince(pin, view);
    report.commonProducts = commonProducts;
    report.pinned = totals(pin);
    report.decisionsChanged = changes.size;
    report.newHolds = held;
    report.recovered = recovered;
    report.changedWinners = suppliers;
  }
  return report;
}

function decimal(n) {
  if (n == null) return "";
  return Math.trunc(n / 100) + "." + String(n % 100).padStart(2, "0");
}

export function reviewCsv(view, saved) {
  const headers = [
    "DataRow",
    "SKU",
    "Title",
    "Variant",
    "Supplier",
    "Role",
    "Currency",
    "Pack",
    "Price",
    "Freight",
    "Stock",
    "Observed",
    "Expires",
    "ReviewDate",
    "MaxAgeDays",
    "Quantity",
    "Packs",
    "Delivered",
    "Eligibility",
    "Decision",
    "Recommended",
    "Shortlisted",
    "EstimatedSaving",
    "Reasons",
  ];
  const { asOf, maxAge, quantity } = view.rules;
  const csv = view.groups.flatMap((group, i) =>
    group.lines.map((line) => {
      const chosen =
        group.status === "switch" ? group.winner : group.status === "keep" ? group.current : null;
      const picked = line === chosen;
      return [
        line.row,
        line.sku,
        line.title,
        line.variant,
        line.supplier,
        line.role,
        line.currency,
        line.pack,
        decimal(line.price),
        decimal(line.freight),
        line.stock,
        line.observed,
        line.expires,
        asOf,
        maxAge,
        quantity,
        line.packs,
        decimal(line.total),
        line.issues.length ? "excluded" : "eligible",
        group.status,
        picked ? "Yes" : "No",
        picked && saved.has(i) ? "Yes" : "No",
        picked ? decimal(group.saving) : "",
        [...new Set([...group.issues, ...line.issues])].join(" "),
      ];
    }),
  );
  csv.sort((a, b) => a[0] - b[0]);
  return [headers, ...csv].map((row) => row.map((v) => csvCell(v ?? "")).join(",")).join("\r\n") + "\r\n";
}

// Use regular sample intervals at larger quantities, plus the exact selection.
export function scaleFor(quantity) {
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 400].find((n) => n * 25 >= quantity);
  return [1, ...Array.from({ length: 25 }, (_, i) => step * (i + 1))].filter(
    (q, i, all) => i === 0 || q !== all[i - 1],
  );
}
