/* global document, Option, TextDecoder, Blob, URL, setTimeout */
import { parseMoney, formatMoney } from "./landed-cost.js";
import { readPlan, writePlan, parseDemand } from "./basket-input.js?v=stress";
import { MAX_SNAPSHOT_BYTES } from "./snapshot-model.js";
import { basketCsv, basketOrders, orderFiles } from "./basket-export.js?v=stress";
import { setupOrder } from "./supply-order.js?v=basket";

const el = (id) => document.getElementById(id);
const set = (id, value) => {
  el(id).textContent = value;
};
export function setupDialogs({ current, preview, commit }) {
  const orders = setupOrder({
    prepareFiles: orderFiles,
    groupLines: (groups) => groups,
    getLines: (bucket) => bucket.lines,
    describe: (lines) =>
      lines.length +
      (lines.length === 1 ? " line" : " lines") +
      " · " +
      lines.reduce((total, line) => total + line.quantity, 0) +
      " units requested",
  });
  for (const b of document.querySelectorAll("[data-close]"))
    b.addEventListener("click", () => b.closest("dialog").close());
  let pending,
    job = 0;
  function check(kind, build) {
    const apply = el(kind === "rules" ? "apply-rules" : "read-apply");
    const result = el(kind === "rules" ? "rule-preview" : "read-result");
    pending = null;
    try {
      pending = preview(build());
      const { report: r, settings: s } = pending;
      const amount = r.held
        ? "Incomplete basket"
        : r.plan
          ? formatMoney(r.plan.total, s.currency) + " delivered"
          : r.requested
            ? "No complete plan"
            : "Empty basket";
      result.textContent =
        amount +
        " · " +
        r.requested +
        " requested · " +
        r.held +
        " held · " +
        r.excluded +
        " omitted · " +
        r.switched +
        " switches" +
        (s.unavailable ? " · Unavailable for new orders — " + s.unavailable.join(", ") : "");
    } catch (error) {
      result.textContent = error.message;
    }
    result.classList.toggle("risk", !pending);
    apply.disabled = !pending;
  }
  const rules = el("rules");
  function checkTerms() {
    check("rules", () => {
      const fees = [];
      for (const [i, field] of Array.from(el("fees").querySelectorAll("input")).entries()) {
        if (!field.value.trim()) continue;
        const amount = parseMoney(field.value);
        if (amount === null) throw new Error("Use positive fees or zero, with up to two decimal places.");
        fees.push({ supplier: current().result.suppliers[i], amount });
      }
      return {
        ...current().settings,
        fees,
        asOf: el("as-of").value,
        maxAge: el("age").valueAsNumber,
        limit: Number(el("max-suppliers").value),
      };
    });
  }
  el("terms").addEventListener("click", () => {
    const { result, settings } = current();
    const fees = new Map(settings.fees.map((f) => [f.supplier, f.amount]));
    el("as-of").value = settings.asOf;
    el("age").value = settings.maxAge;
    const count = Math.max(1, result.suppliers.length);
    el("max-suppliers").replaceChildren(...Array.from({ length: count }, (_, i) => new Option(i + 1, i + 1)));
    el("max-suppliers").value = Math.min(settings.limit, count);
    el("fees").replaceChildren(
      ...result.suppliers.map((name, i) => {
        const label = document.createElement("label");
        label.textContent = name + " · " + settings.currency;
        const field = document.createElement("input");
        field.id = "fee-" + i;
        field.inputMode = "decimal";
        field.placeholder = "Per line";
        field.autocomplete = "off";
        if (fees.has(name)) field.value = (fees.get(name) / 100).toFixed(2);
        label.append(field);
        return label;
      }),
    );
    checkTerms();
    rules.showModal();
    rules.scrollTop = 0;
  });
  rules.addEventListener("input", checkTerms);
  el("use-lines").addEventListener("click", () => {
    for (const field of el("fees").querySelectorAll("input")) field.value = "";
    checkTerms();
  });
  el("apply-rules").addEventListener("click", () => {
    if (!pending) return;
    rules.close();
    commit(pending);
  });
  rules.addEventListener("close", () => {
    el("fees").replaceChildren();
    set("rule-preview", "");
    pending = null;
  });
  function resetInput() {
    job++;
    pending = null;
    el("read-apply").disabled = true;
    el("read-file").value = "";
    set("read-result", "");
    set(
      "read-tip",
      el("read-kind").value === "demand"
        ? "Use SKU and Quantity columns. Products missing from the file will receive zero units. Your delivery rules stay in place."
        : "Apply the saved quantities, currency, delivery fees, supplier availability and buying rules to your current quotes.",
    );
  }
  el("import-plan").addEventListener("click", () => {
    resetInput();
    el("read").showModal();
  });
  el("read-kind").addEventListener("change", resetInput);
  el("read").addEventListener("close", resetInput);
  el("read-file").addEventListener("change", async () => {
    const file = el("read-file").files[0],
      ticket = ++job;
    pending = null;
    el("read-apply").disabled = true;
    if (!file) {
      resetInput();
      return;
    }
    set("read-result", "Checking locally…");
    try {
      if (file.size > MAX_SNAPSHOT_BYTES) throw new Error("Choose a file up to 512 KiB.");
      const bytes = await file.arrayBuffer();
      if (job !== ticket || !el("read").open) return;
      const data = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      check("read", () => {
        if (el("read-kind").value === "plan") return readPlan(data);
        const { settings, result } = current();
        return {
          ...settings,
          quantities: parseDemand(
            data,
            result.items.map((i) => i.sku),
          ),
        };
      });
    } catch (e) {
      if (job === ticket) set("read-result", e.message);
    }
  });
  el("read-apply").addEventListener("click", () => {
    if (!pending) return;
    el("read").close();
    commit(pending, true);
  });
  el("save").addEventListener("click", () => {
    set("export-error", "");
    el("exports").showModal();
  });
  function download(id, name, build) {
    el(id).addEventListener("click", () => {
      try {
        const state = current();
        const link = document.createElement("a");
        link.download = (state.sample ? "sample-" : "") + name;
        link.href = URL.createObjectURL(
          new Blob([build(state)], {
            type: name.endsWith(".csv") ? "text/csv;charset=utf-8" : "application/json",
          }),
        );
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } catch (e) {
        set("export-error", e.message);
      }
    });
  }
  download("save-plan", "basket-plan.json", (s) => writePlan(s.settings));
  download("summary-json", "basket-summary.json", (s) => JSON.stringify(s.report, null, 2) + "\n");
  download("review-csv", "basket-review.csv", (s) => basketCsv(s.result, s.settings));
  el("draft").addEventListener("click", () => {
    const { result, settings, sample } = current();
    try {
      const groups = basketOrders(result, settings, sample).map((o) => ({
        ...o,
        currency: settings.currency,
        groups: o.lines,
      }));
      orders(groups, null, sample);
    } catch (e) {
      set("line-error", e.message);
    }
  });
}
