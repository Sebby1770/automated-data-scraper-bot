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
const names = { switch: "Switch", keep: "Keep", held: "Held", excluded: "Omitted", unplanned: "No plan" };
const label = (item) => item.title || item.sku || "Unknown product";
const size = 8;
export function setupLines(update) {
  let state,
    view = "all",
    vendor = "",
    page = 0;
  const search = el("search");
  function details(index) {
    const { result, settings, allocation } = state;
    const item = result.items[index],
      cost = allocation[index];
    const money = (n) => formatMoney(n, settings.currency);
    const fees = new Map(settings.fees.map((f) => [f.supplier, f.amount]));
    set("detail-title", label(item));
    set(
      "detail-info",
      [item.sku || "Missing SKU", item.variant, item.quantity + " units", names[item.status], ...item.issues]
        .filter(Boolean)
        .join(" · "),
    );
    const lines = el("detail-costs");
    lines.replaceChildren();
    for (const [name, quote, group] of [
      ["Current", item.current, cost.base],
      ["Planned", item.chosen, cost.plan],
    ]) {
      if (!quote || !group) continue;
      const card = node("div", "cost-card");
      card.append(
        node("b", "", name + " · " + quote.supplier),
        node("strong", "", money(group.total)),
        node(
          "p",
          "",
          quote.packs +
            " × " +
            money(quote.price) +
            " + " +
            money(group.freight) +
            (fees.has(quote.supplier) ? " delivery share" : " delivery"),
        ),
        node(
          "small",
          "",
          quote.packs +
            " packs of " +
            quote.pack +
            " · " +
            (quote.packs * quote.pack - item.quantity) +
            " spare units",
        ),
      );
      lines.append(card);
    }
    if (cost.saving < 0)
      lines.append(
        node(
          "p",
          "full",
          "This line costs more in the selected plan. The supplier limit and shared fees apply to the entire basket.",
        ),
      );
    const list = el("quotes");
    list.replaceChildren();
    let position = 0;
    function addQuotes() {
      const quotes = item.lines.slice(position, position + 10);
      for (const q of quotes) {
        const card = node("div", "quote-row");
        const mark = q === item.chosen ? "Chosen · " : q === item.current ? "Current · " : "";
        const shipping = fees.has(q.supplier)
          ? money(fees.get(q.supplier)) + " once per order"
          : formatMoney(q.freight, q.currency) + " per line";
        card.append(
          node("b", "", mark + (q.supplier || "Missing supplier") + " · Row " + q.row),
          node(
            "p",
            "",
            [
              q.variant,
              formatMoney(q.price, q.currency) + " per pack of " + (q.pack ?? "—"),
              shipping,
              (q.stock ?? "—") + " in stock",
            ]
              .filter(Boolean)
              .join(" · "),
          ),
          node("p", "", "Observed " + (q.observed || "—") + " · Expires " + (q.expires || "—")),
        );
        if (q.issues.length && item.quantity) card.append(node("p", "risk", q.issues.join(" ")));
        if (settings.unavailable?.includes(q.supplier))
          card.append(node("p", "risk", "Unavailable for new orders."));
        list.append(card);
      }
      position += quotes.length;
      el("more").hidden = position >= item.lines.length;
    }
    el("more").onclick = addQuotes;
    addQuotes();
    el("detail").showModal();
    el("detail").scrollTop = 0;
  }
  el("detail").addEventListener("close", () => {
    el("more").onclick = null;
    for (const id of ["detail-info", "detail-title", "quotes", "detail-costs"]) el(id).replaceChildren();
  });
  function itemRow(i) {
    const { settings, allocation, result } = state;
    const item = result.items[i],
      cost = allocation[i];
    const row = node("div", "line-row");
    row.dataset.status = item.status;
    const id = "item-" + i;
    const product = node("button", "line-name");
    product.append(
      node("strong", "", label(item)),
      node("small", "", [item.sku || "Missing SKU", item.variant].filter(Boolean).join(" · ")),
    );
    product.addEventListener("click", () => details(i));
    const step = node("div", "quantity");
    const num = node("input", "");
    num.id = id;
    num.type = "number";
    num.min = 0;
    num.max = 10000;
    num.step = 1;
    num.required = true;
    num.inputMode = "numeric";
    num.value = item.quantity;
    num.setAttribute("aria-label", "Units for " + label(item));
    function commit(value, which) {
      if (!Number.isInteger(value) || value < 0 || value > 10000) {
        num.reportValidity();
        num.value = item.quantity;
        return;
      }
      if (item.quantity === value) return;
      const overrides = settings.quantities.filter((v) => v.sku !== item.sku);
      if (value !== settings.quantity) overrides.push({ sku: item.sku, quantity: value });
      update({ ...settings, quantities: overrides });
      const fresh = el(id);
      if (fresh) {
        const active =
          which === 1 ? fresh.nextElementSibling : which === -1 ? fresh.previousElementSibling : fresh;
        if (which || document.activeElement === document.body)
          (active.disabled ? fresh : active).focus({ preventScroll: true });
      }
    }
    num.addEventListener("change", () => commit(num.valueAsNumber));
    num.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit(num.valueAsNumber, 0);
      }
    });
    for (const stepBy of [-1, 1]) {
      const b = node("button", "", stepBy === 1 ? "+" : "−");
      b.setAttribute("aria-label", (stepBy === 1 ? "Increase " : "Decrease ") + label(item));
      b.disabled = !item.sku || (stepBy === 1 ? item.quantity >= 10000 : !item.quantity);
      b.addEventListener("click", () => commit(item.quantity + stepBy, stepBy));
      step.append(b);
    }
    num.disabled = !item.sku;
    step.insertBefore(num, step.lastChild);
    const chosen = node("div", "line-vendor");
    chosen.append(node("strong", "", item.chosen?.supplier ?? names[item.status]));
    if (item.chosen)
      chosen.append(
        node(
          "small",
          "",
          names[item.status] +
            " · " +
            item.chosen.packs +
            (item.chosen.packs === 1 ? " pack" : " packs") +
            " × " +
            item.chosen.pack,
        ),
      );
    const amount = node("b", "line-money", formatMoney(cost.plan?.total, settings.currency));
    const saving = node("b", "line-saving", formatMoney(cost.saving, settings.currency));
    saving.classList.toggle("loss", cost.saving < 0);
    const inspect = node("button", "small-button", "↗");
    inspect.setAttribute("aria-label", "Inspect " + label(item));
    inspect.addEventListener("click", () => details(i));
    row.append(product, step, chosen, amount, saving, inspect);
    return row;
  }

  function render() {
    const { result, report } = state;
    const counts = {
      all: result.items.length,
      ordered: report.requested,
      switch: report.switched,
      held: report.held,
      excluded: report.excluded,
    };
    const q = search.value.trim().toLowerCase();
    for (const b of el("views").children) {
      b.lastElementChild.textContent = counts[b.dataset.kind];
      b.setAttribute("aria-pressed", String(view === b.dataset.kind));
    }
    set(
      "line-caption",
      report.requested +
        " requested · " +
        report.held +
        " held · " +
        report.excluded +
        " omitted · " +
        report.ignored +
        " in other currencies",
    );
    el("filter").hidden = !vendor;
    set("filter-name", vendor ? "Planned supplier · " + vendor : "");
    const ids = [];
    result.items.forEach((item, i) => {
      if (vendor && item.chosen?.supplier !== vendor) return;
      if (view === "ordered" ? !item.quantity : view !== "all" && item.status !== view) return;
      if (
        q &&
        ![item.sku, item.title, item.variant, ...item.lines.map((l) => l.supplier)].some((s) =>
          s.toLowerCase().includes(q),
        )
      )
        return;
      ids.push(i);
    });
    page = Math.max(0, Math.min(page, Math.ceil(ids.length / size) - 1));
    const first = page * size;
    el("products").replaceChildren(...ids.slice(first, first + size).map(itemRow));
    set(
      "line-count",
      ids.length
        ? first + 1 + "–" + Math.min(ids.length, first + size) + " of " + ids.length + " products"
        : "No matches. Try another filter or search.",
    );
    el("prev").disabled = !page;
    el("next").disabled = first + size >= ids.length;
  }
  function reset() {
    view = "all";
    page = 0;
    vendor = "";
    search.value = "";
  }
  search.addEventListener("input", () => {
    page = 0;
    render();
  });
  el("clear-filter").addEventListener("click", () => {
    vendor = "";
    page = 0;
    render();
    search.focus();
  });
  el("prev").addEventListener("click", () => {
    page--;
    render();
  });
  el("next").addEventListener("click", () => {
    page++;
    render();
  });
  for (const b of el("views").children)
    b.addEventListener("click", () => {
      page = 0;
      vendor = "";
      view = b.dataset.kind;
      render();
    });
  return {
    details,
    filter(name) {
      reset();
      vendor = name;
      render();
      el("lines").focus({ preventScroll: true });
      el("lines").scrollIntoView();
    },
    show(next, clear) {
      if (clear) reset();
      state = next;
      if (vendor && !state.result.plan?.orders.some((o) => o.supplier === vendor)) vendor = "";
      render();
    },
  };
}
