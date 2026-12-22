/* global document, fetch, Option, window, structuredClone */
import { parseSnapshot } from "./snapshot-model.js";
import { mapSupply } from "./supply-mapping.js";
import { setupSupplyImport } from "./supply-import.js";
import { planBasket, validateBasketSettings } from "./basket-model.js";
import { readPlan } from "./basket-input.js";
import { allocatedLines, basketReport } from "./basket-export.js";
import { setupDialogs } from "./basket-dialogs.js";
import { showForecast } from "./basket-flow.js";
import { setupLines } from "./basket-lines.js";

const el = (id) => document.getElementById(id);
const set = (id, value) => {
  el(id).textContent = value;
};
const currencies = ["AUD", "GBP", "EUR", "USD"];
let state, source, example;
const history = new Map();

function evaluate(input, data = source) {
  const settings = validateBasketSettings(input);
  if (!data.currencies.includes(settings.currency))
    throw new Error("This currency has no current rows in the loaded quotes.");
  const result = planBasket(data.rows, settings);
  return {
    settings,
    result,
    allocation: allocatedLines(result, settings),
    report: basketReport(result, settings),
    sample: data.sample,
  };
}
function show(next, clear = false) {
  state = next;
  const { currency } = state.settings;
  set("line-error", "");
  set("loading", "");
  const { undo, redo } = history.get(currency);
  el("undo").disabled = !undo.length;
  el("redo").disabled = !redo.length;
  el("currency").value = currency;
  el("board").hidden = el("lines").hidden = false;
  showForecast(state, {
    filter: lines.filter,
    details: lines.details,
    cap(limit) {
      update({ ...state.settings, limit });
      el("caps").children[limit - 1]?.focus({ preventScroll: true });
    },
  });
  lines.show(state, clear);
}

function commit(next, clear = false) {
  const currency = next.settings.currency;
  const slot = history.get(currency) ?? { current: initial(currency), undo: [], redo: [] };
  if (JSON.stringify(slot.current) !== JSON.stringify(next.settings)) {
    slot.undo.push(slot.current);
    if (slot.undo.length > 30) slot.undo.shift();
    slot.current = next.settings;
    slot.redo = [];
  }
  history.set(currency, slot);
  show(next, clear || state.settings.currency !== currency);
}
function update(settings) {
  try {
    commit(evaluate(settings));
  } catch (e) {
    set("line-error", e.message);
  }
}
const lines = setupLines(update);
setupDialogs({ current: () => state, preview: (settings) => evaluate(settings), commit });

function initial(currency, data = source) {
  if (data.initial?.currency === currency) return data.initial;
  const settings = {
    asOf: data.date,
    maxAge: data.maxAge,
    currency,
    quantity: data.quantity,
    limit: 10,
    quantities: [],
    fees: [],
  };
  if (data.selected?.length) {
    const { items } = planBasket(data.rows, settings);
    settings.quantities = items
      .filter((i) => i.sku && !data.selected.includes(i.sku))
      .map((i) => ({ sku: i.sku, quantity: 0 }));
  }
  return settings;
}

function load(data) {
  const available = new Set(
    data.rows
      .filter((row) => row.role.trim().toLowerCase() === "current")
      .map((row) => row.currency.trim().toUpperCase())
      .filter((c) => currencies.includes(c)),
  );
  data.currencies = available.size ? [...available] : ["AUD"];
  const currency = data.currencies.includes(data.currency) ? data.currency : data.currencies[0];
  const next = evaluate(initial(currency, data), data);
  history.clear();
  source = data;
  history.set(currency, { current: next.settings, undo: [], redo: [] });
  set("origin", (data.sample ? "Sample catalogue" : "Local quotes") + " / " + data.rows.length + " rows");
  el("currency").replaceChildren(...data.currencies.map((c) => new Option(c, c)));
  el("currency").disabled = data.currencies.length === 1;
  el("clear-file").hidden = data.sample || !!data.embedded;
  show(next, true);
}
el("currency").addEventListener("change", () => {
  const currency = el("currency").value;
  try {
    const next = evaluate(history.get(currency)?.current ?? initial(currency));
    if (!history.has(currency)) history.set(currency, { current: next.settings, undo: [], redo: [] });
    show(next, true);
  } catch (e) {
    el("currency").value = state.settings.currency;
    set("loading", e.message);
  }
});
for (const [from, to] of [
  ["undo", "redo"],
  ["redo", "undo"],
])
  el(from).addEventListener("click", () => {
    const slot = history.get(state.settings.currency);
    if (!slot[from].length) return;
    slot[to].push(slot.current);
    slot.current = slot[from].pop();
    show(evaluate(slot.current));
  });
el("reset").addEventListener("click", () => commit(evaluate(initial(state.settings.currency)), true));
el("clear-file").addEventListener("click", () => {
  if (!example) return window.location.reload();
  load(example);
  el("load-supply").focus();
});
setupSupplyImport((rows) => {
  try {
    load({ rows, sample: false, date: new Date().toISOString().slice(0, 10), maxAge: 14, quantity: 1 });
    el("board").focus();
  } catch (e) {
    set("loading", e.message);
  }
});
async function sampleFile(path) {
  const response = await fetch("./assets/" + path);
  if (!response.ok) throw new Error("Sample unavailable. Try loading local quotes.");
  return response.text();
}
async function start() {
  try {
    // The parent creates this element explicitly for a local desk handoff.
    // Never take product data from a URL, message event, or browser storage.
    const frame = window.frameElement;
    if (frame?.basketSource) {
      const data = structuredClone(frame.basketSource);
      delete frame.basketSource;
      document.body.classList.add("embedded");
      load(data);
      return;
    }
    const [quotes, plan] = await Promise.all([
      sampleFile("supplier-offers.csv"),
      sampleFile("basket-plan.json"),
    ]);
    const initial = readPlan(plan);
    example = {
      rows: mapSupply(parseSnapshot(quotes)),
      sample: true,
      initial,
      currency: initial.currency,
      date: initial.asOf,
      maxAge: initial.maxAge,
      quantity: initial.quantity,
    };
    load(example);
  } catch (e) {
    set("loading", e.message);
  } finally {
    el("load-supply").disabled = false;
  }
}
start();
