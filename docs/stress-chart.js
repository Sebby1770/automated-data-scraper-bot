/* global document */
import { colors } from "./basket-flow.js?v=stress";
import { formatMoney } from "./landed-cost.js";

export const el = (id) => document.getElementById(id);
export function node(tag, cls, value = "") {
  const element = document.createElement(tag);
  element.className = cls;
  element.textContent = value;
  return element;
}
export const signed = (value, currency) => (value > 0 ? "+" : "") + formatMoney(value, currency);
export function labelDate(value) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).format(new Date(value + "T00:00:00Z"));
}

function svgElement(tag, attrs) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  return element;
}

// The two rings show shares of product count, independent of changes to
// prices and delivery fees. Match colours with the original order diagram.
export function drawSplit(base, trial) {
  const root = el("rings");
  const key = el("ring-key");
  const assigned = (s) => s.result.plan?.orders ?? [];
  const suppliers = [...new Set([...assigned(base), ...assigned(trial)].map((o) => o.supplier))];
  const count = (s, name) => assigned(s).find((o) => o.supplier === name)?.count ?? 0;
  const size = trial.changes.length;
  const chart = svgElement("svg", { viewBox: "0 0 220 220", "aria-hidden": true });
  // The outer tick marks always indicate tenths, including for large inputs.
  for (let i = 0; i < 60; i++) {
    chart.append(
      svgElement("path", {
        d: "M110 3v" + (i % 6 ? 3 : 7),
        stroke: i % 6 ? "#5b6c60" : "#b4c6b6",
        transform: "rotate(" + 6 * i + " 110 110)",
      }),
    );
  }
  function ring(s, radius, width) {
    const circle = (attrs) =>
      svgElement("circle", {
        cx: 110,
        cy: 110,
        r: radius,
        fill: "none",
        pathLength: 100,
        "stroke-width": width,
        ...attrs,
      });
    chart.append(circle({ stroke: "#334039" }));
    let offset = 0;
    for (const [i, supplier] of suppliers.entries()) {
      const share = (100 * count(s, supplier)) / size;
      if (!share) continue;
      const gap = share === 100 ? 0 : Math.min(share * 0.15, 0.62);
      chart.append(
        circle({
          stroke: colors[i],
          "stroke-dasharray": share - gap + " 100",
          "stroke-dashoffset": -offset - gap / 2,
          transform: "rotate(-90 110 110)",
        }),
      );
      offset += share;
    }
  }
  ring(base, 65, 13);
  ring(trial, 86, 20);
  const center = node("div", "ring-center");
  const trialCount = assigned(trial).reduce((sum, o) => sum + o.count, 0);
  const complete = base.complete && trial.complete;
  center.append(
    node("strong", "", complete ? trial.changed : trialCount),
    node("span", "", complete ? "reassigned" : "assigned"),
  );
  center.setAttribute("aria-hidden", "true");
  root.replaceChildren(chart, center);
  key.replaceChildren(node("span", "key-label", "Products · original → trial"));
  for (const [i, name] of suppliers.entries()) {
    const line = node("span", "ring-entry");
    line.style.setProperty("--dot", colors[i]);
    const supplier = node("span", "", name);
    supplier.title = name;
    line.append(supplier, node("b", "", count(base, name) + " → " + count(trial, name)));
    key.append(line);
  }
  if (!suppliers.length) key.append(node("span", "", "No assignments"));
}

export function blockedReason(trial) {
  const { held, uncovered, minimumLimit, settings } = trial;
  const issues = [];
  if (held) issues.push(held + (held === 1 ? " current quote needs" : " current quotes need") + " review");
  if (uncovered)
    issues.push(uncovered + (uncovered === 1 ? " product has" : " products have") + " no supplier");
  if (minimumLimit > settings.limit) issues.push("Raise the supplier limit to " + minimumLimit + " or more");
  return issues.length ? issues.join(" · ") : "Add products to the basket";
}

export function drawOptions({ base, outages, delays }, select) {
  const { currency } = base.settings;
  const max = Math.max(1, ...outages.map((o) => o.delta ?? 0));
  const covered = outages.filter((o) => o.complete).length;
  el("coverage").textContent = outages.length ? covered + "/" + outages.length + " covered" : "";
  el("outages").replaceChildren(
    ...outages.map((entry) => {
      const button = node("button", "outage");
      const label =
        entry.delta !== null
          ? signed(entry.delta, currency)
          : entry.complete
            ? formatMoney(entry.total, currency)
            : "No plan";
      button.append(node("span", "", entry.supplier), node("strong", "", label));
      button.classList.toggle("blocked", !entry.complete);
      button.style.setProperty("--cost", (entry.delta === null ? 100 : (100 * entry.delta) / max) + "%");
      button.setAttribute("aria-label", "Without " + entry.supplier + ", " + label);
      button.onclick = () => select(entry, button);
      return button;
    }),
  );
  if (!outages.length)
    el("outages").append(node("p", "", "No suppliers assigned. Try another limit or restore a supplier."));
  const dates = [base, ...delays];
  const firstFail = dates.findIndex((entry) => !entry.complete);
  const last = firstFail < 0 ? dates.at(-1) : dates[firstFail - 1];
  el("window-hint").textContent = last
    ? "Full basket through " + labelDate(last.settings.asOf) + (firstFail < 0 ? " in this test" : "")
    : "Original basket incomplete";
  el("delay-days").replaceChildren(
    ...dates.map((entry, index) => {
      const button = node("button", "date-day");
      const date = entry.settings.asOf;
      const day = Number(date.slice(-2));
      const dateLabel = !index || day === 1 ? labelDate(date) : String(day);
      const summary = entry.complete ? formatMoney(entry.total, currency) : blockedReason(entry);
      const description = (index ? "+" + index + "d" : "Start") + " · " + date + " · " + summary;
      button.append(node("span", "", dateLabel), node("b", "", entry.complete ? "✓" : "×"));
      button.title = description;
      button.setAttribute("aria-label", dateLabel + ", " + description);
      button.classList.toggle("blocked", !entry.complete);
      button.onclick = () => select(entry, button);
      return button;
    }),
  );
}

export function markBudget({ base, outages, delays }, budget) {
  const mark = (parent, entries) =>
    entries.forEach((entry, i) => {
      const button = el(parent).children[i];
      const over = budget !== null && entry.complete && entry.total > budget;
      button.classList.toggle("over", over);
      if (entry.complete && parent === "delay-days") button.lastElementChild.textContent = over ? "!" : "✓";
      const label = button.getAttribute("aria-label").replace(/ · Over budget$/, "");
      button.setAttribute("aria-label", label + (over ? " · Over budget" : ""));
    });
  mark("delay-days", [base, ...delays]);
  mark("outages", outages);
}
