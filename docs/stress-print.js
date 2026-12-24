/* global document */
import { formatMoney } from "./landed-cost.js";
import { outageBudget } from "./basket-brief.js";

function node(tag, text = "", className = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function table(title, labels) {
  const grid = node("table");
  grid.append(node("caption", title));
  const row = grid.createTHead().insertRow();
  for (const label of labels) row.append(node("th", label));
  grid.createTBody();
  return grid;
}

function status(scenario) {
  const { held, uncovered, minimumLimit, changes } = scenario;
  if (!changes.length) return "No products requested";
  if (minimumLimit !== null) return "Needs a supplier limit of at least " + minimumLimit;
  return held + " held · " + uncovered + " without an eligible supplier";
}

function assignment(scenario, change, money) {
  const item = scenario.result.items[change.index];
  const cell = node("td");
  if (item.chosen) {
    cell.append(node("span", item.chosen.supplier), node("small", money(change.after)));
  } else if (item.status === "held") {
    const reasons = item.current?.issues.length ? item.current.issues : item.issues;
    cell.append(node("b", "Held"), node("small", reasons.join(" ")));
  } else {
    cell.textContent = change.uncovered ? "No eligible supplier" : "Awaiting a feasible basket";
  }
  return cell;
}

// Use the full requested list, independent of the on-screen filter and page.
export function printBrief(stress, trial, budget, sample) {
  const { base, outages } = stress;
  const { currency, maxAge } = base.settings;
  const money = (n) => formatMoney(n, currency);
  const delta = (n) => (n > 0 ? "+" : "") + money(n);
  const article = document.getElementById("print-brief");
  const heading = node("header");
  heading.append(
    node("p", "Scraper Bot / Stress test / " + (sample ? "Synthetic sample" : "Private quotes")),
    node("h1", "Basket comparison"),
    node(
      "p",
      [
        currency,
        "Max quote age " + maxAge + " days",
        budget === null ? "No budget set" : "Budget " + money(budget),
      ].join("  ·  "),
    ),
  );

  function summary(label, scenario) {
    const { settings, complete, total } = scenario;
    const card = node("section");
    card.append(
      node("h2", label + " · " + settings.asOf),
      node("strong", complete ? money(total) : "Incomplete"),
      node(
        "p",
        complete
          ? money(scenario.result.plan.goods) +
              " goods + " +
              money(scenario.result.plan.freight) +
              " delivery"
          : status(scenario),
      ),
      node("p", "Supplier limit " + settings.limit),
      node("p", "Unavailable · " + (settings.unavailable?.join(", ") || "None")),
    );
    if (complete && budget !== null)
      card.append(
        node(
          "b",
          total === budget
            ? "At budget"
            : money(Math.abs(total - budget)) + (total > budget ? " over budget" : " under budget"),
        ),
      );
    return card;
  }

  const overview = node("div", "", "brief-pair");
  overview.append(summary("Original plan", base), summary("Scenario", trial));
  const comparable = base.complete && trial.complete;
  const impact = comparable
    ? "Delivered cost change " + delta(trial.delta) + " · Products reassigned " + trial.changed
    : "Cost changes require two complete baskets. Individual prices include allocated delivery.";
  article.replaceChildren(heading, overview, node("p", impact, "brief-impact"));

  if (trial.changes.length) {
    const lines = table("Requested products · " + trial.changes.length, [
      "Product / units",
      "Original plan",
      "Scenario",
      "Change",
    ]);
    for (const [i, change] of trial.changes.entries()) {
      const item = trial.result.items[change.index];
      const product = node("th", item.title || item.sku || "Unknown product");
      product.append(
        node(
          "small",
          [item.sku || "Missing SKU", item.variant, "× " + item.quantity].filter(Boolean).join(" · "),
        ),
      );
      const row = lines.tBodies[0].insertRow();
      row.append(
        product,
        assignment(base, base.changes[i], money),
        assignment(trial, change, money),
        node("td", comparable ? delta(change.delta) : "—"),
      );
      if (change.changed) row.className = "reassigned";
    }
    article.append(lines);
  }

  if (outages.length) {
    const grid = table("Original plan · Single supplier outages", [
      "Unavailable",
      "Delivered cost",
      "Reassigned",
      "Change",
    ]);
    for (const test of outages)
      grid.tBodies[0]
        .insertRow()
        .append(
          node("th", test.supplier),
          node("td", test.complete ? money(test.total) : "Incomplete"),
          node("td", base.complete && test.complete ? test.changed : "—"),
          node("td", base.complete && test.complete ? delta(test.delta) : "—"),
        );
    article.append(grid);
    const reserve = outageBudget(stress);
    if (reserve !== null) {
      article.append(
        node("p", money(reserve) + " covers any one of these outages on the original date.", "brief-impact"),
      );
    }
  }
  article.append(
    node(
      "footer",
      "Private · Estimates include whole packs and allocated delivery. " +
        "Confirm prices, stock and dates before buying. No order has been placed.",
    ),
  );
}
