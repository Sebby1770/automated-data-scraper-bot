/* global document */
import { categories, evidence } from "./run-review.js";

const el = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
function node(tag, text) {
  const result = document.createElement(tag);
  result.textContent = text;
  return result;
}
const names = { all: "All records", ...categories };
const size = 5;
function valueCell(value) {
  return node("td", value === undefined ? "—" : value === null ? "Invalid" : String(value));
}

export function setupEvidence(stop) {
  let groups, filter, metric, page;
  const search = el("find-id");
  function render() {
    const query = search.value.trim().toLowerCase();
    const list = groups[filter].filter((r) => !query || r.id.toLowerCase().includes(query));
    const offset = page * size;
    const visible = list.slice(offset, offset + size);
    el("review-view").textContent = names[filter];
    el("review-rows").replaceChildren(
      ...visible.map((record) => {
        const tr = node("tr", "");
        tr.dataset.kind = record.kind;
        const key = node("th", "");
        key.scope = "row";
        key.append(
          node("span", record.id || "Blank ID"),
          node("small", record.row ? "Row " + record.row : "Baseline only"),
        );
        tr.append(key);
        if (metric) tr.append(valueCell(record.before), valueCell(record.value));
        tr.append(node("td", record.note));
        return tr;
      }),
    );
    el("review-empty").hidden = list.length > 0;
    el("back-page").disabled = page === 0;
    el("forward-page").disabled = offset + size >= list.length;
    el("page-info").textContent = list.length
      ? offset + 1 + "–" + (offset + visible.length) + " of " + list.length
      : "0 records";
    for (const button of el("review-groups").children)
      button.setAttribute("aria-pressed", String(button.dataset.kind === filter));
  }
  search.addEventListener("input", () => {
    page = 0;
    render();
  });
  el("back-page").addEventListener("click", () => {
    page--;
    render();
  });
  el("forward-page").addEventListener("click", () => {
    page++;
    render();
  });
  // Interacting with evidence pins the run during autoplay.
  for (const id of ["evidence", "inspect-run"]) {
    for (const action of ["focusin", "pointerdown"]) el(id).addEventListener(action, stop);
  }
  function show(kind) {
    search.value = "";
    filter = kind;
    page = 0;
    render();
  }
  const buttons = Object.entries(names).map(([kind, name]) => {
    const button = node("button", name);
    button.dataset.kind = kind;
    button.append(node("b", ""));
    button.addEventListener("click", () => show(kind));
    return button;
  });
  el("review-groups").replaceChildren(...buttons);
  return function update(series, entry, mapping, contract) {
    const { baselineRun, run, count, quality } = entry;
    const baseline = baselineRun ? series[baselineRun - 1] : null;
    metric = mapping.metric;
    groups = evidence(series[run - 1], baseline, mapping, contract);
    groups.all = Object.values(groups).flat();
    el("review-run").textContent =
      "Run " + pad(run) + " / " + (quality.status === "hold" ? "Held" : "Passed");
    el("review-count").textContent =
      (baseline ? baseline.items.length + " → " : "") + count + (count === 1 ? " row" : " rows");
    el("review-context").textContent = baseline
      ? "Compared with accepted run " + pad(baselineRun)
      : "No earlier run has passed.";
    el("review-key").textContent = mapping.key;
    el("review-before").hidden = el("review-now").hidden = !metric;
    el("review-before").textContent = "Prior " + metric;
    el("review-now").textContent = "Run " + pad(run) + " " + metric;
    el("review-note").textContent =
      "Data rows start at 1. Missing IDs appear for context. " +
      (groups.issue.some((r) => r.repeated)
        ? "All copies of a duplicate are flagged. The gate counts only repeats."
        : "Only the selected fields are compared.");
    const segments = [];
    for (const button of buttons) {
      const kind = button.dataset.kind,
        n = groups[kind].length;
      button.lastElementChild.textContent = n;
      button.disabled = !n && kind !== "all";
      if (kind !== "all" && n) {
        const segment = node("span", "");
        segment.dataset.kind = kind;
        segment.style.flexGrow = n;
        segments.push(segment);
      }
    }
    el("review-strip").replaceChildren(...segments);
    show(groups.issue.length ? "issue" : groups.absent.length ? "absent" : "all");
  };
}
