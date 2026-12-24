/* global window, document, Option, URL, Blob, setTimeout */
import { formatMoney, parseMoney } from "./landed-cost.js";
import { writePlan } from "./basket-input.js?v=stress";
import { compareBasket, stressBasket } from "./basket-stress.js";
import { outageBudget, stressReport, stressCsv } from "./basket-brief.js";
import { renewalCalendar, renewals } from "./basket-renewals.js";
import { printBrief } from "./stress-print.js";
import { drawOptions, drawSplit, markBudget, blockedReason, el, node, signed } from "./stress-chart.js";
import { comparisonRows, showRenewals } from "./stress-lines.js";

function same(a, b) {
  const list = a.unavailable ?? [];
  return (
    a.asOf === b.asOf &&
    a.limit === b.limit &&
    list.length === (b.unavailable?.length ?? 0) &&
    list.every((name) => b.unavailable.includes(name))
  );
}

function download(name, text, type) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: type + ";charset=utf-8" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function describe(base, trial, entry) {
  const { complete, changed, delta, settings, total } = trial;
  const { asOf, currency, limit, unavailable } = settings;
  const original = same(base.settings, settings);
  const title = original
    ? "Original basket"
    : entry?.supplier
      ? "Without " + entry.supplier
      : entry?.days
        ? "Order on " + asOf
        : "Custom · " + asOf;
  el("trial-type").textContent = complete ? "Delivered cost" : "Coverage check";
  el("trial-title").textContent = title;
  el("trial-total").textContent = complete ? formatMoney(total, currency) : "Incomplete";
  el("original-price").textContent = base.complete
    ? "Original " + formatMoney(base.total, currency)
    : "Original basket incomplete";
  el("trial-total").classList.toggle("long", el("trial-total").textContent.length > 12);
  el("trial-total").classList.toggle("blocked", !complete);
  const badge = el("trial-delta");
  badge.textContent =
    delta === null
      ? complete
        ? "Original basket incomplete"
        : "No complete price"
      : delta
        ? signed(delta, currency) + " vs original"
        : "Same delivered cost";
  badge.classList.toggle("extra", delta > 0 || !complete);
  const active = trial.result.plan?.orders.length ?? 0;
  const products = trial.changes.length + (trial.changes.length === 1 ? " product" : " products");
  const impact = !complete
    ? blockedReason(trial)
    : (base.complete ? changed + " of " + products + " reassigned" : products + " covered") +
      " · " +
      active +
      (active === 1 ? " supplier" : " suppliers");
  el("trial-impact").textContent = impact;
  el("trial-live").textContent = [title, el("trial-total").textContent, badge.textContent, impact].join(". ");
  el("compare-note").textContent = [
    "Scenario on " + asOf,
    "Supplier limit " + limit,
    "Unavailable for orders — " + (unavailable?.join(", ") || "none"),
    delta === null ? "Cost changes require two complete baskets." : "",
  ]
    .filter(Boolean)
    .join(" · ");
  el("apply-trial").disabled = original || !complete;
}

export function setupStress(apply) {
  const compare = comparisonRows();
  const budgets = new Map();
  const input = el("budget");
  const modal = el("scenario");
  const files = el("brief");
  let rows, stress, sample, trial, pending, budget, calendar, original, active;
  const prefix = () => (sample ? "sample-" : "");
  function checkBudget() {
    const { base } = stress;
    const { currency } = base.settings;
    const value = input.value.trim();
    budgets.set(currency, value);
    budget = parseMoney(value);
    const invalid = !!value && budget === null;
    input.setAttribute("aria-invalid", String(invalid));
    const note = el("budget-feedback");
    const gap = budget !== null && trial.complete ? budget - trial.total : null;
    note.classList.toggle("warn", invalid || gap < 0);
    note.textContent = invalid
      ? "Use an amount like 5400.00 without commas."
      : budget === null
        ? "Flag scenarios over your limit."
        : !trial.complete
          ? "A complete basket is needed to check the budget."
          : gap === 0
            ? "At budget"
            : formatMoney(Math.abs(gap), currency) + (gap > 0 ? " under budget" : " over budget");
    markBudget(stress, budget);
    el("trial-files").disabled = invalid;
  }
  input.oninput = checkBudget;
  el("use-reserve").onclick = () => {
    const value = outageBudget(stress);
    if (value === null) return;
    input.value = Math.floor(value / 100) + "." + String(value % 100).padStart(2, "0");
    checkBudget();
    input.focus({ preventScroll: true });
  };

  function select(entry, selected, preview) {
    const { base } = stress;
    trial = preview ?? (entry === base ? base : compareBasket(rows, base.settings, entry.settings));
    for (const button of document.querySelectorAll("#outages button, #delay-days button"))
      button.setAttribute("aria-pressed", String(selected === button));
    describe(base, trial, entry);
    drawSplit(base, trial);
    compare(base, trial);
    checkBudget();
    el("scenario-file").disabled = !trial.complete;
  }

  function preview() {
    const { base } = stress;
    const checkboxes = el("trial-vendors").querySelectorAll("input");
    pending = null;
    try {
      const settings = {
        ...base.settings,
        asOf: el("trial-date").value,
        limit: Number(el("trial-limit").value),
        unavailable: base.result.suppliers.filter((_, i) => checkboxes[i].checked),
      };
      pending = compareBasket(rows, base.settings, settings);
      el("trial-preview").textContent = pending.complete
        ? formatMoney(pending.total, settings.currency) +
          " delivered" +
          (pending.delta !== null ? " · " + signed(pending.delta, settings.currency) + " vs original" : "")
        : blockedReason(pending);
    } catch (error) {
      el("trial-preview").textContent = error.message;
    }
    el("trial-preview").classList.toggle("warning", !pending?.complete);
    el("try-scenario").disabled = !pending;
  }
  function populate(settings) {
    const suppliers = stress.base.result.suppliers;
    el("trial-date").value = settings.asOf;
    const count = Math.max(1, suppliers.length, settings.limit);
    el("trial-limit").replaceChildren(...Array.from({ length: count }, (_, i) => new Option(i + 1, i + 1)));
    el("trial-limit").value = settings.limit;
    el("trial-vendors").replaceChildren(
      ...suppliers.map((name) => {
        const label = node("label", "");
        const box = node("input", "");
        box.type = "checkbox";
        box.checked = settings.unavailable?.includes(name) ?? false;
        label.append(box, node("span", "", name));
        return label;
      }),
    );
    preview();
  }
  el("customize").onclick = () => {
    populate(trial.settings);
    modal.showModal();
    modal.scrollTop = 0;
  };
  modal.oninput = preview;
  modal.onclose = () => {
    pending = null;
    el("trial-vendors").replaceChildren();
    el("trial-preview").textContent = "";
  };
  el("trial-reset").onclick = () => populate(stress.base.settings);
  el("try-scenario").onclick = () => {
    if (!pending) return;
    select(null, null, pending);
    modal.close();
  };
  el("apply-trial").onclick = () => {
    if (trial?.complete) apply(trial.settings);
  };

  el("trial-files").onclick = () => {
    el("brief-error").textContent = "";
    files.showModal();
  };
  function file(id, name, build, type = "application/json") {
    el(id).onclick = () => {
      try {
        download(prefix() + name, build(), type);
      } catch (e) {
        el("brief-error").textContent = e.message;
      }
    };
  }
  file("scenario-file", "scenario-plan.json", () => writePlan(trial.settings));
  file(
    "summary-stress",
    "stress-tests.json",
    () => JSON.stringify(stressReport(stress, budget), null, 2) + "\n",
  );
  file("csv-stress", "stress-tests.csv", () => stressCsv(stress, budget), "text/csv");
  el("save-calendar").onclick = () => {
    try {
      download(prefix() + "quote-renewals.ics", renewalCalendar(calendar), "text/calendar");
    } catch (e) {
      el("calendar-error").textContent = e.message;
    }
  };
  el("print-trial").onclick = () => {
    files.close();
    window.print();
  };
  window.addEventListener("beforeprint", () => {
    if (active && trial) printBrief(stress, trial, budget, sample);
  });
  window.addEventListener("afterprint", () => el("print-brief").replaceChildren());

  function clear() {
    budgets.clear();
    input.value = "";
    if (!stress) return;
    rows = stress = trial = pending = calendar = original = null;
    compare(null, null);
    showRenewals([]);
    for (const id of [
      "outages",
      "delay-days",
      "rings",
      "ring-key",
      "trial-title",
      "compare-note",
      "trial-live",
      "print-brief",
      "trial-vendors",
      "trial-preview",
      "trial-total",
      "trial-delta",
      "budget-feedback",
      "original-price",
      "reserve-text",
      "trial-impact",
    ])
      el(id).replaceChildren();
    el("renewal-more").onclick = null;
  }
  return {
    clear,
    show(state, source) {
      // Switching views should retain a trial until its original basket changes.
      active = !!state;
      if (!state || state === original) return;
      original = state;
      rows = source;
      sample = state.sample;
      stress = stressBasket(rows, state.settings);
      const { base, outages } = stress;
      const currency = base.settings.currency;
      input.value = budgets.get(currency) ?? "";
      el("budget-code").textContent = currency;
      drawOptions(stress, select);
      const reserve = outageBudget(stress);
      el("use-reserve").hidden = reserve === null;
      el("reserve-text").textContent =
        reserve !== null
          ? formatMoney(reserve, currency) + " covers any one of these outages."
          : base.complete
            ? "Some outages need another supplier or quote."
            : "Complete the original basket to size a backup budget.";
      calendar = renewals(base.result, base.settings);
      showRenewals(calendar);
      if (outages.length) select(outages[0], el("outages").firstElementChild);
      else select(base, el("delay-days").firstElementChild);
    },
  };
}
