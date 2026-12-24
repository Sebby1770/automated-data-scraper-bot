/* global document, fetch, Option, window, structuredClone */
import { parseSnapshot } from "./snapshot-model.js";
import { mapSupply } from "./supply-mapping.js";
import { setupSupplyImport } from "./supply-import.js";
import { planBasket, validateBasketSettings } from "./basket-model.js?v=stress";
import { readPlan } from "./basket-input.js?v=stress";
import { allocatedLines, basketReport } from "./basket-export.js?v=stress";
import { setupDialogs } from "./basket-dialogs.js?v=stress";
import { showForecast } from "./basket-flow.js?v=stress";
import { setupLines } from "./basket-lines.js?v=stress";
import { setupStress } from "./stress-view.js";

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
  showForecast(state, {
    filter: lines.filter,
    details: lines.details,
    cap(limit) {
      update({ ...state.settings, limit });
      el("caps").children[limit - 1]?.focus({ preventScroll: true });
    },
  });
  lines.show(state, clear);
  renderMode();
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
const stress = setupStress((settings) => {
  const next = evaluate(settings);
  if (!next.result.plan || next.report.held) throw new Error("Only complete plans can be applied.");
  changeMode(false, next);
});
const intro = el("intro-copy").textContent;
const stressHash = () => ["#stress", "#comparison"].includes(window.location.hash);
let testing = stressHash();

function renderMode() {
  el("mode-row").hidden = false;
  el("plan-view").setAttribute("aria-pressed", String(!testing));
  el("stress-view").setAttribute("aria-pressed", String(testing));
  el("board").hidden = el("lines").hidden = el("planner-warning").hidden = testing;
  el("stress-board").hidden = el("comparison").hidden = !testing;
  const emphasis = document.createElement("em");
  emphasis.textContent = testing ? "test." : "planner.";
  el("page-title").replaceChildren(testing ? "Stress " : "Basket ", emphasis);
  set(
    "intro-copy",
    testing ? "Can you still fill your basket if a supplier drops out or your order slips a week?" : intro,
  );
  document.title = (testing ? "Basket stress test" : "Basket planner") + " · Scraper Bot";
  const skip = document.querySelector(".skip");
  skip.href = testing ? "#comparison" : "#lines";
  skip.textContent = testing ? "Skip to comparison" : "Skip to basket lines";
  const { unavailable, asOf, currency } = state.settings;
  const summary = testing ? currency + " · " + asOf + " · " + state.report.requested + " requested" : "";
  set(
    "mode-note",
    [summary, unavailable && "Unavailable for orders — " + unavailable.join(", ")]
      .filter(Boolean)
      .join(" · "),
  );
  el("restore-suppliers").hidden = testing || !unavailable;
  el("undo-trial").hidden = testing || el("undo").disabled;
  stress.show(testing ? state : null, source.rows);
}

function changeMode(active, next) {
  testing = active;
  window.history.replaceState(null, "", active ? "#stress" : "#plan");
  if (next) commit(next, true);
  else renderMode();
  el(active ? "stress-view" : "plan-view").focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: "instant" });
}
el("plan-view").onclick = () => testing && changeMode(false);
el("stress-view").onclick = () => !testing && changeMode(true);
el("restore-suppliers").onclick = () => update({ ...state.settings, unavailable: [] });
el("undo-trial").onclick = () => el("undo").click();
window.addEventListener("hashchange", () => {
  const active = stressHash();
  if (state && active !== testing) {
    testing = active;
    renderMode();
  }
});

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
  stress.clear();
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
    el(testing ? "stress-board" : "board").focus();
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
