/* global document */
import { formatMoney } from "./landed-cost.js";
const el = (id) => document.getElementById(id);
const set = (id, text) => {
  el(id).textContent = text;
};
const node = (tag, cls, value = "") => {
  const n = document.createElement(tag);
  n.className = cls;
  n.textContent = value;
  return n;
};
export const colors = [
  "#d0fa70",
  "#82dfed",
  "#ffac71",
  "#e6b5fd",
  "#73eda9",
  "#feda66",
  "#ffa8b8",
  "#c4c6ff",
  "#a1e5cc",
  "#ffcf9d",
];
const margin = 8;

// Each path represents one SKU, not a monetary amount. Keep each destination's
// inputs adjacent and order by file row to minimise crossings within a group.
function diagram(items, plan, money, details, filter) {
  const root = el("flow");
  root.replaceChildren();
  if (!plan) {
    root.append(node("p", "no-plan", "No order split yet"));
    set("flow-help", "Review the quantities and supplier limit below.");
    return;
  }
  const vendors = plan.orders;
  const active = items.map((item, index) => ({ item, index })).filter((v) => v.item.chosen);
  const compact = active.length > 9;
  const diagram = node("div", "diagram" + (compact ? " many" : ""));
  const left = node("div", "origins"),
    right = node("div", "destinations");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "0 0 300 320");
  svg.setAttribute("preserveAspectRatio", "none");
  diagram.append(left, svg, right);
  const y = (i, n) => margin + ((i + 0.5) * (320 - margin * 2)) / n;
  for (const [i, entry] of active.entries()) {
    if (compact) break;
    const { item, index } = entry;
    const target = vendors.findIndex((b) => b.supplier === item.chosen.supplier);
    const dest = vendors[target];
    const bundle = active.filter((a) => a.item.chosen.supplier === dest.supplier);
    const local = bundle.indexOf(entry);
    const spacing = Math.min(12, 175 / vendors.length / dest.count);
    const y1 = y(i, active.length);
    const y2 = y(target, vendors.length) + (local - (dest.count - 1) / 2) * spacing;
    const source = node("button", "strand");
    const label = item.title || item.sku;
    source.title = label + " · " + dest.supplier;
    source.setAttribute(
      "aria-label",
      label + ", " + item.quantity + " units from " + dest.supplier + ". Inspect quote",
    );
    source.append(node("span", "", label), node("b", "", "×" + item.quantity));
    source.addEventListener("click", () => details(index));
    source.style.setProperty("--accent", colors[target]);
    left.append(source);
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", "M0 " + y1 + " C134 " + y1 + " 166 " + y2 + " 300 " + y2);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", colors[target]);
    path.setAttribute("stroke-width", Math.max(4, spacing - 0.7));
    path.dataset.target = String(target);
    svg.append(path);
    for (const event of ["mouseenter", "focus"])
      source.addEventListener(event, () => path.classList.add("lit"));
    for (const event of ["mouseleave", "blur"])
      source.addEventListener(event, () => path.classList.remove("lit"));
  }
  for (const [i, order] of vendors.entries()) {
    const dest = node("button", "destination");
    dest.style.setProperty("--accent", colors[i]);
    dest.style.setProperty("--share", (100 * order.total) / Math.max(1, plan.total) + "%");
    dest.title = "Show products from " + order.supplier;
    dest.append(
      node("span", "", order.supplier),
      node("strong", "", money(order.total)),
      node("small", "", order.count + (order.count === 1 ? " product" : " products")),
    );
    dest.addEventListener("click", () => filter(order.supplier));
    for (const event of ["mouseenter", "focus", "mouseleave", "blur"])
      dest.addEventListener(event, () => {
        const on = event === "mouseenter" || event === "focus";
        for (const p of svg.children) p.classList.toggle("muted", on && p.dataset.target !== String(i));
      });
    right.append(dest);
  }
  root.append(diagram);
  set(
    "flow-help",
    compact
      ? "Select a supplier to view its products."
      : "Each line is one product. Select a supplier to filter the basket.",
  );
}

export function showForecast(state, { details, filter, cap }) {
  const { settings, result, report } = state;
  const { saving, base, plan, items, frontier } = result;
  const money = (n) => formatMoney(n, settings.currency);
  set("result-title", report.held ? "Partial cost" : "Delivered cost");
  set("proposed", money(plan?.total));
  el("proposed").classList.toggle("long", el("proposed").textContent.length > 11);
  set("baseline", money(base?.total));
  set("goods", money(plan?.goods));
  set("shipping", money(plan?.freight));
  set(
    "saving",
    saving == null
      ? "No complete plan"
      : saving === 0
        ? "Same as current cost"
        : money(Math.abs(saving)) + (saving > 0 ? " estimated saving" : " extra cost"),
  );
  el("saving").classList.toggle("caution", saving == null || saving < 0);
  const products = items.filter((item) => item.chosen).length;
  set(
    "allocation-count",
    products +
      (products === 1 ? " product" : " products") +
      " / " +
      (plan?.orders.length ?? 0) +
      (plan?.orders.length === 1 ? " supplier" : " suppliers"),
  );
  set(
    "rule-summary",
    settings.asOf + " · Max age " + settings.maxAge + " days · " + settings.fees.length + " fixed fees",
  );
  diagram(items, plan, money, details, filter);
  const limit = Math.min(settings.limit, frontier.length);
  el("caps").replaceChildren(
    ...frontier.map((point) => {
      const b = node("button", "cap");
      b.append(
        node("span", "", point.limit + (point.limit === 1 ? " supplier" : " suppliers")),
        node("strong", "", point.total == null ? "Unavailable" : money(point.total)),
      );
      b.setAttribute("aria-pressed", String(limit === point.limit));
      b.addEventListener("click", () => cap(point.limit));
      return b;
    }),
  );
  const notes = [];
  if (report.held)
    notes.push(
      report.held +
        (report.held === 1 ? " product needs review." : " products need review.") +
        " Held lines are outside both totals. Resolve them before exporting orders.",
    );
  if (!base && !report.held) notes.push("No items in the basket. Add units to a product below.");
  if (base && !plan && !frontier.some((entry) => entry.total !== null))
    notes.push("Some products have no available supplier. Restore suppliers or review your basket.");
  else if (base && !plan)
    notes.push(
      "The selected supplier limit cannot fill this basket. Raise the limit or revise the quantities.",
    );
  set("planner-warning", notes.join(" "));
  set("totals-live", plan ? money(plan.total) + " delivered. " + el("saving").textContent : notes.join(" "));
  el("draft").disabled = !plan || !!report.held;
}
