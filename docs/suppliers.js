/* global document, fetch, Blob, URL, setTimeout, Option, window */
import { parseSnapshot } from "./snapshot-model.js";
import { formatMoney } from "./landed-cost.js?v=supply";
import { mapSupply } from "./supply-mapping.js";
import { setupSupplyImport } from "./supply-import.js";
import { setupOrder } from "./supply-order.js";
import { scenario, changesSince, shortlistGroups, summaryReport, reviewCsv } from "./supply-review.js";
import { setupChart } from "./supply-chart.js";
import { setupQueue } from "./supply-queue.js";
import { supplySummary } from "./supply-model.js";

const el = (id) => document.getElementById(id);
const set = (id, value) => {
  el(id).textContent = value;
};
const order = setupOrder();
const queue = setupQueue(updateShortlist);
const plot = setupChart(changeUnits);
const saved = new Set();
let rows,
  view,
  pin,
  sample,
  example,
  valid = false;
const defaultRules = () => ({
  asOf: sample ? "2026-06-15" : new Date().toISOString().slice(0, 10),
  maxAge: 14,
  quantity: 10,
});

function updateShortlist() {
  el("open-order").disabled = !valid || !saved.size;
  el("draft-link").disabled = !valid;
  el("draft-link").hidden = el("picks").hidden = !saved.size;
  set("pick-count", saved.size + (saved.size === 1 ? " product shortlisted" : " products shortlisted"));
  const { currencies } = supplySummary(shortlistGroups(view, saved));
  el("pick-totals").replaceChildren(
    ...currencies.map((t) => {
      const p = document.createElement("p");
      p.textContent =
        t.currency +
        " · " +
        formatMoney(t.planned, t.currency) +
        " delivered · " +
        formatMoney(t.saving, t.currency) +
        " potential saving";
      return p;
    }),
  );
  set("open-order", saved.size ? "Prepare order (" + saved.size + ")" : "Prepare order");
}
function forecast() {
  const currency = el("ccy").value;
  const money = (n) => formatMoney(n, currency);
  const costs = view.summary.currencies.find((t) => t.currency === currency);
  const scoped = view.groups.filter((g) => g.currency === currency);
  const q = view.rules.quantity;
  const count = costs?.count ?? 0;
  set("total-saving", money(costs?.saving));
  el("percent-saving").hidden = !costs?.saving;
  set("percent-saving", costs?.baseline ? ((costs.saving / costs.baseline) * 100).toFixed(1) + "% less" : "");
  set("baseline", money(costs?.baseline));
  set("proposed", money(costs?.planned));
  set("switches", scoped.filter((g) => g.status === "switch").length + " of " + count);
  const context = scoped.length
    ? count +
      " of " +
      scoped.length +
      " " +
      currency +
      " products compared at " +
      q +
      (q === 1 ? " unit" : " units") +
      " each."
    : "No recognised baseline currency. Review the held products.";
  set("coverage", context);
  set("status-live", context + (costs ? " Potential saving " + money(costs.saving) + "." : ""));
  plot(rows, view, currency);
}
function render() {
  const rules = view.rules;
  el("decrease").disabled = rules.quantity <= 1;
  el("increase").disabled = rules.quantity >= 10000;
  for (const b of el("presets").children)
    b.setAttribute("aria-pressed", String(+b.textContent === rules.quantity));
  el("comparison").hidden = !pin;
  set("pin", pin ? "Replace pin ＋" : "Pin scenario ＋");
  let changes = new Set();
  if (pin) {
    const delta = changesSince(pin, view);
    changes = delta.changes;
    el("pin-costs").replaceChildren(
      ...delta.commonProducts.map((t) => {
        const p = document.createElement("p");
        p.textContent =
          t.currency +
          " savings · " +
          formatMoney(t.pinnedSaving, t.currency) +
          " → " +
          formatMoney(t.currentSaving, t.currency) +
          " across " +
          t.count +
          (t.count === 1 ? " product" : " products") +
          " eligible in both scenarios.";
        return p;
      }),
    );
    if (!delta.commonProducts.length) set("pin-costs", "No products qualify in both scenarios.");
    set(
      "pin-title",
      "Pinned · " + pin.rules.quantity + " units · " + pin.rules.asOf + " · " + pin.rules.maxAge + " days",
    );
    set(
      "pin-stat",
      changes.size +
        " decisions changed · " +
        delta.held +
        " new holds · " +
        delta.recovered +
        " recovered · " +
        delta.suppliers +
        " different winning suppliers",
    );
  } else {
    set("pin-costs", "");
    set("pin-title", "");
    set("pin-stat", "");
  }
  updateShortlist();
  forecast();
  queue.update(view, pin, saved, changes);
}

function calculate() {
  const inputs = ["units", "age", "as-of"];
  const settings = {
    quantity: el("units").valueAsNumber,
    maxAge: el("age").valueAsNumber,
    asOf: el("as-of").value,
  };
  let next,
    error = "";
  try {
    next = scenario(rows, settings);
  } catch (e) {
    error = e.message;
  }
  valid = !!next;
  set("invalid", error ? error + " Showing the last valid comparison." : "");
  for (const id of inputs) el(id).setAttribute("aria-invalid", String(!el(id).checkValidity()));
  for (const id of [
    "pin",
    "open-order",
    "draft-link",
    "export-review",
    "export-report",
    "shortlist",
    "plan-basket",
  ])
    el(id).disabled = !valid;
  if (!valid) return;
  if (saved.size && Object.keys(settings).some((k) => view.rules[k] !== settings[k])) saved.clear();
  view = next;
  render();
}
function writeRules(rules) {
  el("units").value = rules.quantity;
  el("as-of").value = rules.asOf;
  el("age").value = rules.maxAge;
  calculate();
}
function changeUnits(n) {
  el("units").value = Math.max(1, Math.min(10000, n));
  calculate();
}
function load(data, isSample) {
  rows = data;
  sample = isSample;
  pin = null;
  queue.reset();
  saved.clear();
  set("origin", (sample ? "Sample catalogue" : "Local file") + " / " + rows.length + " quotes");
  el("clear-supply").hidden = sample;
  const currencies = Array.from(
    new Set(
      rows
        .filter((l) => l.role.trim().toLowerCase() === "current")
        .map((l) => l.currency.trim().toUpperCase())
        .filter((c) => ["AUD", "GBP", "EUR", "USD"].includes(c)),
    ),
  );
  el("ccy").replaceChildren(...currencies.map((c) => new Option(c, c)));
  el("ccy").hidden = !currencies.length;
  el("ccy").disabled = currencies.length < 2;
  el("scenario").hidden = el("products").hidden = false;
  writeRules(defaultRules());
}
function download(name, data, type) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = (sample ? "sample-" : "") + name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
el("export-review").addEventListener("click", () =>
  download("supplier-review.csv", reviewCsv(view, saved), "text/csv;charset=utf-8"),
);
el("export-report").addEventListener("click", () =>
  download(
    "supplier-summary.json",
    JSON.stringify(summaryReport(view, pin, sample), null, 2) + "\n",
    "application/json",
  ),
);
el("open-order").addEventListener("click", () =>
  order(shortlistGroups(view, saved), view.rules.quantity, sample),
);
el("draft-link").addEventListener("click", () => el("open-order").click());
el("clear-picks").addEventListener("click", () => {
  saved.clear();
  render();
  el("search").focus();
});
for (const id of ["age", "as-of", "units"]) el(id).addEventListener("input", calculate);
el("ccy").addEventListener("change", forecast);
el("decrease").addEventListener("click", () => changeUnits(view.rules.quantity - 1));
el("increase").addEventListener("click", () => changeUnits(view.rules.quantity + 1));
for (const b of el("presets").children) b.addEventListener("click", () => changeUnits(Number(b.textContent)));
el("reset-rules").addEventListener("click", () => writeRules(defaultRules()));
el("pin").addEventListener("click", () => {
  pin = view;
  render();
});
el("unpin").addEventListener("click", () => {
  pin = null;
  writeRules(view.rules);
  el("pin").focus();
});
el("restore").addEventListener("click", () => writeRules(pin.rules));
el("clear-supply").addEventListener("click", () => {
  if (!example) return window.location.reload();
  load(example, true);
  el("load-supply").focus();
});
setupSupplyImport((data) => {
  if (
    (saved.size || pin) &&
    !window.confirm("Loading new quotes will clear this shortlist and pinned scenario. Continue?")
  )
    return;
  set("load-message", "");
  load(data, false);
  el("scenario").focus();
});
async function start() {
  try {
    const response = await fetch("./assets/supplier-offers.csv");
    if (!response.ok) throw new Error("Sample unavailable");
    example = mapSupply(parseSnapshot(await response.text()));
    load(example, true);
    set("load-message", "");
  } catch {
    set("load-message", "Couldn’t load the sample. Reload the page or load your own quotes.");
  }
  el("load-supply").disabled = false;
}
const planner = el("basket-window");
el("plan-basket").addEventListener("click", () => {
  if (!valid) return;
  const frame = document.createElement("iframe");
  const selected = shortlistGroups(view, saved);
  frame.title = "Basket planner";
  const currency = el("ccy").value;
  frame.basketSource = {
    rows,
    sample,
    embedded: true,
    date: view.rules.asOf,
    maxAge: view.rules.maxAge,
    quantity: view.rules.quantity,
    currency:
      selected.length && !selected.some((g) => g.currency === currency) ? selected[0].currency : currency,
    selected: selected.map((g) => g.sku),
  };
  frame.src = "./basket.html";
  planner.append(frame);
  planner.showModal();
});
el("close-basket").addEventListener("click", () => planner.close());
planner.addEventListener("close", () => planner.querySelector("iframe")?.remove());
start();
