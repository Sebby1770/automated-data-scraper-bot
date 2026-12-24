import { formatMoney } from "./landed-cost.js";
import { el, node, signed } from "./stress-chart.js";

const show = {
  all: () => true,
  moved: (change) => change.changed,
  cost: (change) => !!change.delta,
  issue: (change) => !change.to,
};

function totals(base, trial) {
  const currency = base.settings.currency;
  const group = (scenario, key) => (scenario.complete ? scenario.result.plan[key] : null);
  el("change-totals").replaceChildren(
    ...[
      ["goods", "Goods"],
      ["freight", "Delivery"],
      ["total", "Delivered"],
    ].map(([key, name]) => {
      const card = node("div", "");
      const original = group(base, key);
      const current = group(trial, key);
      card.append(
        node("span", "", name),
        node("strong", "", formatMoney(original, currency) + " → " + formatMoney(current, currency)),
      );
      if (trial.delta !== null) card.append(node("b", "", signed(current - original, currency)));
      return card;
    }),
  );
}

function lineDetails(scenario, change, original) {
  const cost = original ? change.before : change.after;
  const item = scenario.result.items[change.index];
  const { currency, unavailable } = scenario.settings;
  const box = node("div", "");
  box.append(node("b", "", original ? "Original plan" : "Scenario"));
  if (item.chosen) {
    const { packs, price, pack, row, observed, expires } = item.chosen;
    const money = (n) => formatMoney(n, currency);
    box.append(
      node("p", "", packs + " × " + money(price) + " + " + money(cost - packs * price) + " delivery"),
      node("p", "", packs + " packs of " + pack + " · " + (packs * pack - item.quantity) + " spare units"),
      node("p", "", "Row " + row + " · Seen " + observed + " · Expires " + expires),
    );
  } else if (item.status === "held") {
    box.append(node("p", "", [...item.issues, ...(item.current?.issues ?? [])].join(" ")));
  } else {
    const eligible = item.lines.some((q) => !q.issues.length && !unavailable?.includes(q.supplier));
    box.append(
      node(
        "p",
        "",
        eligible
          ? "This product has a valid quote, but the entire basket cannot be assigned under these rules."
          : "No available supplier has a valid quote for this product.",
      ),
    );
  }
  if (!original && (!item.chosen || change.changed)) {
    for (const q of item.lines) {
      if (q === item.chosen || (item.chosen && change.from !== q.supplier)) continue;
      const issues = [...q.issues];
      if (unavailable?.includes(q.supplier)) issues.push("Unavailable for new orders.");
      if (issues.length)
        box.append(node("p", "quote-issue", (q.supplier || "Row " + q.row) + " · " + issues.join(" ")));
    }
  }
  return box;
}

function row(base, trial, change) {
  const { index, sku, title, from, to, before, after, delta } = change;
  const item = trial.result.items[index];
  const { currency } = trial.settings;
  const detail = node("details", "change-row");
  const summary = node("summary", "");
  const label = node("span", "");
  label.append(
    node("b", "", title || sku || "Unknown product"),
    node("small", "", (sku || "Missing SKU") + " · " + item.quantity + " units"),
  );
  summary.append(label);
  for (const [supplier, amount, name, scenario] of [
    [from, before, "Original", base],
    [to, after, "Trial", trial],
  ]) {
    const side = node("span", "change-side");
    const missing =
      scenario.result.items[index].status === "held"
        ? "On hold"
        : scenario === trial && change.uncovered
          ? "No supplier"
          : "Unassigned";
    side.append(
      node("small", "side-label", name),
      node("b", "", supplier ?? missing),
      node("small", "", formatMoney(amount, currency)),
    );
    summary.append(side);
  }
  const difference = node("strong", "change-delta", signed(delta, currency));
  if (delta) difference.classList.add(delta > 0 ? "increase" : "decrease");
  summary.append(difference);
  detail.append(summary);
  // Build the audit trail on demand for large catalogues.
  detail.ontoggle = () => {
    if (!detail.open || detail.childElementCount > 1) return;
    const more = node("div", "breakdown");
    more.append(lineDetails(base, change, true), lineDetails(trial, change, false));
    detail.append(more);
  };
  return detail;
}

export function comparisonRows() {
  const filters = el("change-filters").children;
  const search = el("find-change");
  const size = 8;
  let base,
    trial,
    entries,
    page = 0,
    filter = "all";
  function render() {
    const q = search.value.toLowerCase().trim();
    const list = entries.filter(
      (c) =>
        show[filter](c) && (!q || [c.title, c.sku, c.from, c.to].some((k) => k?.toLowerCase().includes(q))),
    );
    const first = page * size;
    el("change-rows").replaceChildren(...list.slice(first, first + size).map((c) => row(base, trial, c)));
    el("change-prev").disabled = !page;
    el("change-next").disabled = first + size >= list.length;
    el("change-count").textContent = list.length
      ? first + 1 + "–" + Math.min(list.length, first + size) + " of " + list.length + " products"
      : "No products match this view.";
    for (const control of filters)
      control.setAttribute("aria-pressed", String(control.dataset.filter === filter));
  }
  for (const control of filters)
    control.onclick = () => {
      page = 0;
      filter = control.dataset.filter;
      render();
    };
  search.oninput = () => {
    page = 0;
    render();
  };
  el("change-prev").onclick = () => {
    page--;
    render();
  };
  el("change-next").onclick = () => {
    page++;
    render();
  };
  return (before, after) => {
    base = before;
    trial = after;
    page = 0;
    search.value = "";
    filter = "all";
    if (!trial) {
      entries = [];
      el("change-rows").replaceChildren();
      el("change-totals").replaceChildren();
      return;
    }
    totals(base, trial);
    const rank = (c) =>
      c.uncovered || trial.result.items[c.index].status === "held"
        ? -1
        : !c.to
          ? 0
          : c.changed
            ? 1
            : c.delta
              ? 2
              : 3;
    entries = [...trial.changes].sort((a, b) => rank(a) - rank(b) || Math.abs(b.delta) - Math.abs(a.delta));
    for (const control of filters)
      control.lastElementChild.textContent = entries.filter(show[control.dataset.filter]).length;
    render();
  };
}

export function showRenewals(entries) {
  const dates = new Map();
  for (const entry of entries) {
    if (!dates.has(entry.lastDay)) dates.set(entry.lastDay, []);
    dates.get(entry.lastDay).push(entry);
  }
  const list = el("renewal-list");
  list.replaceChildren();
  el("calendar-error").textContent = "";
  el("save-calendar").disabled = !entries.length;
  el("renewal-note").textContent = entries.length
    ? "Original plan · " +
      entries.length +
      (entries.length === 1 ? " quote" : " quotes") +
      " across " +
      dates.size +
      (dates.size === 1 ? " date." : " dates.") +
      " Review by " +
      entries[0].lastDay +
      "."
    : "No valid quotes to renew in the original plan.";
  const reasons = { age: "Age limit", expiry: "Expires", both: "Age and expiry" };
  const next = el("renewal-more");
  const days = [...dates];
  function addBatch() {
    for (const [date, group] of days.splice(0, 8)) {
      const section = node("details", "");
      const heading = node("summary", "", date);
      heading.append(node("span", "", group.length + (group.length === 1 ? " quote" : " quotes")));
      section.append(heading);
      section.ontoggle = () => {
        if (!section.open || section.childElementCount > 1) return;
        for (const e of group) {
          const p = node("p", "");
          p.append(
            node("b", "", e.title),
            node("span", "", e.sku + " · " + e.supplier),
            node(
              "span",
              "",
              (e.role === "current" ? "Reference" : "Selected offer") + " · " + reasons[e.reason],
            ),
          );
          section.append(p);
        }
      };
      list.append(section);
    }
    next.hidden = !days.length;
  }
  next.onclick = addBatch;
  addBatch();
}
