/* global document, window */
import { formatMoney } from "./landed-cost.js?v=supply";
const el = (id) => document.getElementById(id);
const set = (id, text) => {
  el(id).textContent = text;
};
const node = (tag, cls, value) => {
  const n = document.createElement(tag);
  n.className = cls;
  if (value != null) n.textContent = value;
  return n;
};
const statuses = { switch: "Switch", keep: "Keep", held: "Held" };
const title = (g) => g.title || g.sku || "Data row " + g.lines[0].row;
const countIssues = (g) => g.lines.filter((l) => l.issues.length).length;
const pagesize = 6;
function explanation(g) {
  if (g.status === "held") return g.issues.join(" ") + " Check the source details below.";
  if (g.status === "switch")
    return (
      "Switch to " +
      g.winner.supplier +
      " to save " +
      formatMoney(g.saving, g.currency) +
      " including freight."
    );
  const extra = g.winner.total - g.current.total;
  return (
    "Keep " +
    g.current.supplier +
    ". " +
    (extra
      ? "The best alternative costs " + formatMoney(extra, g.currency) + " more."
      : "The best alternative matches the current cost.")
  );
}
function outcome(g) {
  if (g.status === "held") return "Held";
  return (
    (g.status === "switch" ? g.winner : g.current).supplier +
    " · " +
    formatMoney(g.saving, g.currency) +
    " saving"
  );
}

function quoteCard(line, group, quantity) {
  const held = !!line.issues.length;
  const best =
    !held && group.status !== "held" && (group.status === "switch" ? group.winner : group.current) === line;
  const current = line.role === "current";
  const detail = node("details", "quote" + (held ? " excluded" : best ? " winner" : ""));
  const heading = node("summary", "");
  const name = node("span", "vendor");
  name.append(
    node("strong", "", line.supplier || "Unnamed supplier"),
    node(
      "small",
      "",
      [
        current ? "Current" : line.role === "offer" ? "Offer" : "Unknown role",
        held ? "Excluded" : best ? "Lowest cost" : null,
        "Row " + line.row,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
  );
  heading.append(name, node("b", "price", held ? "Excluded" : formatMoney(line.total, line.currency)));
  detail.append(heading);
  const money = (n) => formatMoney(n, line.currency);
  if (!held && line.total !== null) {
    const breakdown = node("div", "calculation");
    const unitCount = line.packs * line.pack;
    const row = node(
      "p",
      "",
      line.packs + " × " + money(line.price) + " + " + money(line.freight) + " freight",
    );
    row.append(node("strong", "", money(line.total)));
    breakdown.append(
      row,
      node(
        "p",
        "",
        line.pack + " per pack · " + unitCount + " supplied · " + (unitCount - quantity) + " surplus",
      ),
    );
    detail.append(breakdown);
  }
  const info = node("dl", "facts");
  for (const [key, value] of [
    ["Variant", line.variant || "Missing"],
    ["Currency", line.currency || "Missing"],
    ["Units per pack", line.pack ?? "Invalid"],
    ["Stock in units", line.stock ?? "Invalid"],
    ["Pack price", money(line.price)],
    ["Freight", money(line.freight)],
    ["Observed", line.observed || "Missing"],
    ["Expires", line.expires || "Missing"],
  ]) {
    const pair = node("div", "");
    pair.append(node("dt", "", key), node("dd", "", value));
    info.append(pair);
  }
  detail.append(info);
  detail.open = best;
  const card = node("div", "quote-wrap");
  card.append(detail);
  if (held) card.append(node("p", "why", line.issues.join(" ")));
  return card;
}

export function setupQueue(onSave) {
  const search = el("search"),
    sort = el("sort");
  let view,
    pin,
    saved,
    changes,
    visible = [],
    filter = "all",
    page = 0,
    selected = -1,
    quoteCount = 0;
  function reset() {
    search.value = "";
    sort.value = "saving";
    filter = "all";
    selected = -1;
    page = 0;
  }
  function quotes() {
    const g = view.groups[selected];
    const rows = g.lines.slice(quoteCount, quoteCount + 10);
    el("quote-list").append(...rows.map((line) => quoteCard(line, g, view.rules.quantity)));
    quoteCount += rows.length;
    el("more-quotes").hidden = quoteCount >= g.lines.length;
  }
  function detail() {
    const g = view.groups[selected];
    el("empty").hidden = !!g;
    el("selection").hidden = !g;
    set(
      "empty-note",
      filter === "saved"
        ? "Add a product marked Switch to start a shortlist."
        : "Change the filter or try another search.",
    );
    el("quote-list").replaceChildren();
    for (const id of ["identity", "product", "verdict", "change-note"]) set(id, "");
    if (!g) return;
    set("identity", [g.sku || "Missing SKU", g.variant, g.currency].filter(Boolean).join(" / "));
    set("product", title(g));
    set("verdict", explanation(g));
    el("verdict").dataset.status = g.status;
    el("change-note").hidden = !pin;
    if (pin) set("change-note", "Pinned decision · " + outcome(pin.groups[selected]));
    el("shortlist").hidden = g.status !== "switch";
    el("shortlist").setAttribute("aria-pressed", String(saved.has(selected)));
    set("shortlist", saved.has(selected) ? "✓ Shortlisted" : "＋ Shortlist");
    quoteCount = 0;
    quotes();
  }
  function showPage() {
    const first = page * pagesize;
    const indices = visible.slice(first, first + pagesize);
    if (!indices.includes(selected)) selected = indices[0] ?? -1;
    el("queue").replaceChildren(
      ...indices.map((i) => {
        const g = view.groups[i];
        const button = node("button", "product-row");
        button.dataset.status = g.status;
        button.setAttribute("aria-pressed", String(selected === i));
        const identity = node("span", "item");
        const warnings = countIssues(g);
        identity.append(
          node("strong", "", title(g)),
          node(
            "small",
            "",
            [g.sku || "Missing SKU", g.lines.length + " quotes", warnings ? warnings + " excluded" : null]
              .filter(Boolean)
              .join(" · "),
          ),
        );
        const result = node("span", "value");
        result.append(
          node("strong", "", g.status === "held" ? "—" : formatMoney(g.saving, g.currency)),
          node("small", "", saved.has(i) ? "✓ Shortlisted" : statuses[g.status]),
        );
        button.append(identity, result);
        button.addEventListener("click", () => {
          selected = i;
          for (const b of el("queue").children) b.setAttribute("aria-pressed", String(b === button));
          detail();
          if (
            window.matchMedia("(max-width: 850px)").matches ||
            button.getBoundingClientRect().top >
              el("decision").getBoundingClientRect().top + window.innerHeight * 0.55
          ) {
            el("decision").focus({ preventScroll: true });
            el("decision").scrollIntoView({ block: "start" });
          }
        });
        return button;
      }),
    );
    set(
      "range-info",
      visible.length ? first + 1 + "–" + (first + indices.length) + " of " + visible.length : "0 products",
    );
    el("back-page").disabled = page === 0;
    el("forward-page").disabled = first + pagesize >= visible.length;
    detail();
  }
  function refresh() {
    const query = search.value.trim().toLowerCase();
    const { groups, summary } = view;
    const counts = { all: groups.length, ...summary, saved: saved.size, changed: changes.size };
    for (const b of el("filters").children) {
      const key = b.dataset.view;
      b.hidden = key === "changed" && !pin;
      b.lastElementChild.textContent = counts[key];
      b.setAttribute("aria-pressed", String(filter === key));
    }
    visible = groups
      .map((g, i) => i)
      .filter((i) => {
        const g = groups[i];
        if (
          filter === "saved"
            ? !saved.has(i)
            : filter === "changed"
              ? !changes.has(i)
              : filter !== "all" && filter !== g.status
        )
          return false;
        return (
          !query ||
          g.lines.some((l) =>
            [l.sku, l.title, l.supplier, l.variant].some((s) => s.toLowerCase().includes(query)),
          )
        );
      });
    const order = { switch: 0, keep: 1, held: 2 };
    if (sort.value !== "file")
      visible.sort((a, b) => {
        const x = groups[a],
          y = groups[b];
        if (sort.value === "sku") return x.sku.localeCompare(y.sku);
        if (sort.value === "risk") return countIssues(y) - countIssues(x);
        return (
          order[x.status] - order[y.status] || x.currency.localeCompare(y.currency) || y.saving - x.saving
        );
      });
    page = Math.max(0, Math.floor(visible.indexOf(selected) / pagesize));
    showPage();
  }
  function restart() {
    selected = -1;
    refresh();
  }
  el("more-quotes").addEventListener("click", quotes);
  el("shortlist").addEventListener("click", () => {
    if (view.groups[selected]?.status !== "switch") return;
    if (!saved.delete(selected)) saved.add(selected);
    refresh();
    onSave();
    if (selected < 0) el("show-all").focus();
  });
  el("back-page").addEventListener("click", () => {
    page--;
    showPage();
  });
  el("forward-page").addEventListener("click", () => {
    page++;
    showPage();
  });
  el("show-all").addEventListener("click", () => {
    reset();
    refresh();
    search.focus();
  });
  for (const b of el("filters").children)
    b.addEventListener("click", () => {
      filter = b.dataset.view;
      restart();
    });
  search.addEventListener("input", restart);
  sort.addEventListener("change", restart);
  return {
    reset,
    update(next, pinned, shortlist, changed) {
      if ((filter === "changed" && !pinned) || (filter === "saved" && !shortlist.size)) filter = "all";
      view = next;
      pin = pinned;
      saved = shortlist;
      changes = changed;
      set(
        "review-summary",
        view.groups.length +
          " products across all currencies · " +
          view.summary.excluded +
          " excluded quotes. Open any supplier for the calculation and source details.",
      );
      refresh();
    },
  };
}
