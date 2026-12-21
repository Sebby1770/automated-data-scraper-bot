/* global structuredClone, document, window, fetch, Blob, URL, Option, setTimeout, requestAnimationFrame */
import { parseSnapshot, compareSnapshots, diffCsv, MAX_SNAPSHOT_BYTES } from "./snapshot-model.js";
import { filePicker } from "./lab-files.js";
import {
  createCopy,
  currentCsv,
  currentJson,
  hasDuplicate,
  originalRow,
  previewCell,
  previewExclusion,
  undo,
} from "./lab-edits.js";

const el = (id) => document.getElementById(id);
const set = (id, text) => {
  el(id).textContent = text;
};
const node = (tag, value, cls = "") => {
  const n = document.createElement(tag);
  if (value != null) n.textContent = value;
  if (cls) n.className = cls;
  return n;
};
const labels = {
  changed: "Changed",
  added: "Added",
  removed: "Removed",
  invalid: "Unmatched",
  unchanged: "Unchanged",
};
const colors = {
  changed: "#d2ff69",
  added: "#85e5cf",
  removed: "#ff9b62",
  invalid: "#ffb6c9",
  unchanged: "#acbcb1",
};
const statuses = Object.keys(labels);
const cases = { issues: "Supplier update", clean: "Corrected file", schema: "Missing column" };
const pageSize = 6;
let sample, result, active, matching, offset, picked, pending;
const keyName = (field) => field.name.toLowerCase();
const viewValue = (row, index) => (!row || index < 0 ? "—" : row[index].trim() ? row[index] : "Blank");
const isNarrow = () => window.matchMedia("(max-width: 760px)").matches;

function badge(status) {
  return node("span", labels[status], "tag " + status);
}

function renderScope() {
  const { before, after, key, mode } = active;
  set("scope-caption", mode ? "Sample / " + cases[mode] : "Your comparison");
  set("scope-totals", before.rows.length + " → " + after.rows.length + " rows");
  set("scope-key", "Key · " + key);
  set("record-total", result.records.length);
  const svg = el("flow"),
    controls = el("breakdown");
  svg.replaceChildren();
  controls.replaceChildren();
  // Draw a bounded bundle for each non-empty group. Counts remain exact
  // in the buttons even for datasets too dense for individual strokes.
  const bundles = statuses.map((s) => Math.min(17, result.counts[s]));
  const total = bundles.reduce((a, b) => a + b, 0);
  let strand = 0;
  statuses.forEach((s, i) => {
    const count = result.counts[s];
    const button = node("button", null, "meter " + s);
    button.type = "button";
    button.disabled = !count;
    button.append(node("span", labels[s]), node("strong", count));
    button.dataset.group = s;
    button.title = "Show " + labels[s].toLowerCase() + " entries";
    button.addEventListener("click", () => focusStatus(s));
    controls.append(button);
    const group = document.createElementNS(svg.namespaceURI, "g");
    group.dataset.group = s;
    svg.append(group);
    const size = bundles[i];
    const centre = i * 42 + 21;
    for (let j = 0; j < size; j++) {
      const a = 105 + (strand++ - (total - 1) / 2) * Math.min(1.85, 72 / total);
      const b = centre + (j - (size - 1) / 2) * Math.min(3.15, 29 / size);
      const path = document.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("d", "M0 " + a + " C126 " + a + " 168 " + b + " 303 " + b + " H319");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", colors[s]);
      path.setAttribute("stroke-width", "1.35");
      path.setAttribute("opacity", s === "unchanged" ? ".65" : ".96");
      group.append(path);
    }
    if (size) {
      const terminal = document.createElementNS(svg.namespaceURI, "rect");
      const height = Math.max(9, Math.min(31, size * 3.15 + 2));
      for (const [key, v] of Object.entries({
        x: 314,
        y: centre - height / 2,
        width: 6,
        height,
        rx: 2,
        fill: colors[s],
      }))
        terminal.setAttribute(key, v);
      group.append(terminal);
    }
    const spotlight = (visible) => {
      for (const other of svg.children) other.classList.toggle("dim", visible && other !== group);
    };
    for (const event of ["focus", "pointerenter"]) button.addEventListener(event, () => spotlight(true));
    for (const event of ["blur", "pointerleave"]) button.addEventListener(event, () => spotlight(false));
  });
}

function showFields(on) {
  el("show-fields").setAttribute("aria-pressed", String(on));
  el("show-records").setAttribute("aria-pressed", String(!on));
  el("field-panel").hidden = !on;
  el("record-panel").hidden = on;
}
function focusStatus(s) {
  el("search").value = "";
  el("status").value = s;
  showFields(false);
  filter();
  el("status").focus({ preventScroll: true });
  el("review").scrollIntoView();
}
function renderFields() {
  const grid = el("field-grid");
  grid.replaceChildren();
  for (const f of result.fields) {
    const section = node("section", null, "field " + f.state);
    const head = node("div", null, "detail-key");
    head.append(node("h3", f.name), node("span", f.state, "mono"));
    section.append(head);
    for (const side of ["before", "after"]) {
      const size = active[side].rows.length,
        filled = f[side + "Filled"];
      const header = node("div", null, "measure");
      const description =
        f[side + "Type"] === "absent"
          ? "Missing column"
          : filled + " / " + size + " filled · " + f[side + "Type"];
      header.append(node("span", side === "before" ? "Previous" : "Current"), node("strong", description));
      const bar = node("progress");
      bar.max = size || 1;
      bar.value = filled;
      bar.setAttribute("aria-hidden", "true");
      section.append(header, bar);
    }
    const blanks =
      f.afterIndex < 0 ? [] : result.records.filter((r) => r.after && !r.after[f.afterIndex].trim());
    if (blanks.length) {
      const action = node(
        "button",
        "Review " + blanks.length + (blanks.length === 1 ? " blank" : " blanks") + " →",
        "link",
      );
      action.addEventListener("click", () => {
        const option = new Option("Blank · " + f.name, "blank/" + f.afterIndex);
        if (!Array.from(el("status").options).some((o) => o.value === option.value)) el("status").add(option);
        focusStatus(option.value);
      });
      section.append(action);
    }
    grid.append(section);
  }
}

function nameFor(row) {
  const value = active.title;
  return (
    (value && (row.after?.[value.afterIndex] || row.before?.[value.beforeIndex])) ||
    row.id ||
    "Missing identifier"
  );
}
function showDetail(r) {
  const panel = el("detail");
  panel.hidden = !r;
  el("edit-actions").hidden = !r?.after;
  set("edit-origin", r?.after ? "Original data row " + originalRow(active.copy, r.after) : "");
  el("values").replaceChildren();
  for (const id of ["badge", "detail-title", "detail-note", "key"]) set(id, "");
  if (!r) return;
  set("key", active.key + " / " + (r.id || "Blank"));
  set("detail-title", nameFor(r));
  const hint = {
    changed: r.changes.length + (r.changes.length === 1 ? " field changed" : " fields changed"),
    added: "Only in the current file.",
    removed: "Only in the previous file.",
    unchanged: "All shared values match.",
    invalid: r.issue,
  };
  set("detail-note", hint[r.status]);
  el("badge").replaceChildren(badge(r.status));
  for (const f of result.fields) {
    const tr = node("tr");
    const heading = node("th", f.name);
    heading.scope = "row";
    const changed = r.changes.includes(f.name);
    const different = f.beforeIndex < 0 || f.afterIndex < 0;
    if (changed || different) tr.className = "highlight";
    if (changed || different)
      heading.append(node("small", changed ? "Changed" : f.beforeIndex < 0 ? "Added" : "Removed"));
    tr.append(heading);
    for (const side of ["before", "after"]) {
      const idx = f[side + "Index"],
        row = r[side];
      const td = node("td", viewValue(row, idx));
      if (!row || idx < 0) td.className = "absent";
      else if (!row[idx].trim()) td.className = "blank";
      tr.append(td);
    }
    el("values").append(tr);
  }
}
function renderPage() {
  const chunk = matching.slice(offset, offset + pageSize);
  const list = el("list");
  list.replaceChildren();
  if (!chunk.includes(picked)) picked = chunk[0];
  const select = (r) => {
    picked = r;
    for (const [i, btn] of [...list.querySelectorAll("button")].entries())
      btn.setAttribute("aria-pressed", String(chunk[i] === r));
    showDetail(r);
  };
  for (const row of chunk) {
    const b = node("button");
    const main = node("span");
    main.append(
      node("strong", nameFor(row)),
      node(
        "small",
        row.issue ||
          (row.id || "Blank key") + (row.changes.length ? " · " + row.changes.slice(0, 3).join(", ") : ""),
      ),
    );
    b.append(main, badge(row.status));
    b.addEventListener("click", () => {
      select(row);
      if (isNarrow()) {
        el("detail").focus({ preventScroll: true });
        el("detail").scrollIntoView();
      }
    });
    list.append(b);
  }
  if (!chunk.length) list.append(node("p", "No matching entries. Try a different status or search.", "zero"));
  select(picked);
  set(
    "range",
    chunk.length ? offset + 1 + "–" + (offset + chunk.length) + " of " + matching.length : "0 entries",
  );
  el("prev").disabled = offset === 0;
  el("next").disabled = offset + pageSize >= matching.length;
}
function filter(focusRow) {
  const query = el("search").value.trim().toLowerCase();
  const group = el("status").value;
  const fieldIndex = group.startsWith("blank/") ? Number(group.slice(6)) : -1;
  for (const b of el("breakdown").children) b.setAttribute("aria-pressed", String(group === b.dataset.group));
  matching = result.records.filter((row) => {
    if (group === "gaps") {
      if (!row.after || !active.gaps.some((index) => !row.after[index].trim())) return false;
    } else if (fieldIndex >= 0) {
      if (!row.after || row.after[fieldIndex].trim()) return false;
    } else if (group !== "all" && group !== row.status) return false;
    return (
      !query ||
      [row.id, ...(row.before || []), ...(row.after || [])].some((value) =>
        value.toLowerCase().includes(query),
      )
    );
  });
  const target = focusRow ? matching.findIndex((r) => r.after === focusRow) : -1;
  offset = target < 0 ? 0 : Math.floor(target / pageSize) * pageSize;
  picked = matching[target] || matching.slice(0, pageSize).find((r) => r.status === "changed") || matching[0];
  renderPage();
}

function display(before, copy, key, names, mode = "", focusRow) {
  const after = copy.current;
  const report = compareSnapshots(before, after, key);
  const title = report.fields.find(
    (f) => ["title", "name", "headline", "product"].includes(keyName(f)) && f.name !== key,
  );
  result = report;
  const gaps = report.fields
    .filter(
      (f) =>
        f.afterIndex >= 0 &&
        f.beforeFilled > 0 &&
        f.beforeFilled === before.rows.length &&
        f.afterFilled < after.rows.length,
    )
    .map((f) => f.afterIndex);
  active = { before, after, key, mode, title, gaps, copy, names };
  el("notice").hidden = true;
  el("review").hidden = false;
  el("samples").hidden = !mode;
  el("own").hidden = !!mode;
  set("files", names.join(" → "));
  for (const b of document.querySelectorAll("[data-case]"))
    b.setAttribute("aria-pressed", String(b.dataset.case === mode));
  renderScope();
  renderHistory(copy);
  set("num-fields", report.fields.length);
  set("num-records", report.records.length);
  const hold = report.status === "hold";
  const decision = hold ? "Hold for review" : "Checks passed";
  el("verdict").classList.toggle("hold", hold);
  set("decision", decision);
  set("lamp", hold ? "!" : "✓");
  set(
    "decision-tag",
    hold
      ? "Quality check / " + report.reasons.length + (report.reasons.length === 1 ? " issue" : " issues")
      : "Quality check / Clear",
  );
  const reasons = hold ? report.reasons : ["Every row has a unique key. All previous columns are present."];
  el("flags").replaceChildren(...reasons.map((reason) => node("li", reason)));
  set("announce", decision + ". " + reasons.join(" "));
  set(
    "inspect",
    report.counts.invalid ? "See unmatched" : hold || !report.counts.changed ? "Check fields" : "See changes",
  );
  el("gaps").hidden = !gaps.length;
  const opts = [new Option("All entries (" + report.records.length + ")", "all")];
  for (const s of statuses) opts.push(new Option(labels[s] + " (" + report.counts[s] + ")", s));
  if (gaps.length) opts.push(new Option("New blanks", "gaps"));
  el("status").replaceChildren(...opts);
  el("search").value = "";
  renderFields();
  showFields(false);
  filter(focusRow);
  set(
    "summary",
    (mode ? "" : names.join(" → ") + " · ") +
      (copy.edits.length ? "Working copy · " + editCount(copy.edits.length) + " · " : "") +
      statuses.map((s) => labels[s] + " " + report.counts[s]).join(" · "),
  );
}

function describeEdit(copy, edit) {
  const { origin, previous, next, column } = edit;
  const line = node("div", null, "edit-description");
  line.append(
    node("strong", "Row " + origin + " · " + (next ? copy.current.columns[column] : "Exclude duplicate")),
  );
  if (next) {
    const quote = (value) => (value ? JSON.stringify(value) : "Blank");
    line.append(node("span", quote(previous[column]) + " → " + quote(next[column])));
  } else {
    // Show all field values so even near-identical duplicates can be distinguished.
    line.append(
      node(
        "span",
        previous.map((value, i) => copy.current.columns[i] + " " + JSON.stringify(value)).join(" · "),
      ),
    );
  }
  return line;
}

function editCount(count) {
  return count + (count === 1 ? " edit" : " edits");
}

function renderHistory(copy) {
  set("download-note", "");
  const count = copy.edits.length;
  el("working").hidden = !count;
  if (!count) el("audit").open = false;
  set("edit-count", editCount(count) + " · Review history");
  const list = el("edit-history");
  list.replaceChildren();
  for (const edit of copy.edits.slice().reverse()) {
    const item = node("li");
    item.append(describeEdit(copy, edit));
    list.append(item);
  }
}

function refresh(copy, row) {
  const { before, key, names, mode } = active;
  display(before, copy, key, names, mode, row);
  el("verdict").focus({ preventScroll: true });
  el("verdict").scrollIntoView();
}

function clearPreview() {
  pending = null;
  el("edit-impact").hidden = true;
  el("apply-edit").disabled = true;
  set("apply-edit", "Apply edit");
  for (const id of ["edit-error", "edit-verdict", "edit-change", "edit-metrics", "edit-reasons"]) set(id, "");
}

function chooseField() {
  clearPreview();
  el("edit-value").value = picked.after[el("edit-field").value];
}

function openEditor() {
  const { copy, after, key } = active;
  const row = picked.after;
  const blank = row.findIndex((value) => !value.trim());
  const field = picked.status === "invalid" ? key : picked.changes[0];
  const preferred = picked.status !== "invalid" && blank >= 0 ? blank : after.columns.indexOf(field);
  set("edit-context", "Original data row " + originalRow(copy, row) + " · " + nameFor(picked));
  el("edit-field").replaceChildren(...after.columns.map((name, i) => new Option(name, String(i))));
  el("edit-field").selectedIndex = Math.max(0, preferred);
  el("exclude-row").hidden = !hasDuplicate(copy, row, key);
  chooseField();
  el("edit-dialog").showModal();
  el("edit-value").focus();
}

function previewEdit(exclude) {
  clearPreview();
  const { before, copy, key } = active;
  const column = Number(el("edit-field").value);
  const value = el("edit-value").value;
  try {
    // Textareas normalise line endings, including before the first keystroke.
    const original = picked.after[column];
    const next = original.replace(/\r\n?/g, "\n") === value ? original : value;
    pending = exclude
      ? previewExclusion(copy, picked.after, key)
      : previewCell(copy, picked.after, column, next);
  } catch (error) {
    set("edit-error", error.message);
    return;
  }
  const report = compareSnapshots(before, pending.current, key);
  const impact = el("edit-impact");
  const hold = report.status === "hold";
  impact.classList.toggle("hold", hold);
  set("edit-verdict", hold ? "Would stay on hold" : "Would pass checks");
  if (hold && result.status !== "hold") set("edit-verdict", "Would need review");
  el("edit-change").replaceChildren(describeEdit(pending, pending.edits.at(-1)));
  for (const [label, from, to] of [
    ["Issues", result.reasons.length, report.reasons.length],
    ["Unmatched", result.counts.invalid, report.counts.invalid],
    ["Changed", result.counts.changed, report.counts.changed],
    ["Rows", copy.current.rows.length, pending.current.rows.length],
  ]) {
    const item = node("span", label);
    item.append(node("strong", from + " → " + to));
    el("edit-metrics").append(item);
  }
  el("edit-reasons").replaceChildren(...report.reasons.map((reason) => node("li", reason)));
  impact.hidden = false;
  el("apply-edit").disabled = false;
  set("apply-edit", exclude ? "Exclude row" : "Apply edit");
  el("apply-edit").scrollIntoView({ block: "nearest" });
}

el("edit-record").addEventListener("click", openEditor);
el("edit-field").addEventListener("change", chooseField);
el("edit-value").addEventListener("input", clearPreview);
el("preview-edit").addEventListener("click", () => previewEdit(false));
el("exclude-row").addEventListener("click", () => previewEdit(true));
el("apply-edit").addEventListener("click", () => {
  if (!pending) return;
  const copy = pending;
  const last = copy.edits.at(-1);
  const keyIndex = copy.current.columns.indexOf(active.key);
  const selected = last.next || copy.current.rows.find((row) => row[keyIndex].trim() === picked.id);
  el("edit-dialog").close();
  refresh(copy, selected);
});
for (const id of ["close-edit", "cancel-edit"])
  el(id).addEventListener("click", () => el("edit-dialog").close());
el("edit-dialog").addEventListener("close", () => {
  clearPreview();
  set("edit-context", "");
  el("edit-value").value = "";
  el("edit-field").replaceChildren();
});
el("undo-edit").addEventListener("click", () => {
  const { copy } = active;
  refresh(undo(copy), copy.edits.at(-1).previous);
});
el("reset-edits").addEventListener("click", () => {
  if (confirmDiscard()) refresh(createCopy(active.copy.source));
});

function loadSample(mode) {
  if (!sample) return;
  const [before, current] = sample;
  const after = structuredClone(current);
  // Explicitly model the supplier's corrected file, without guessing fixes
  // for any imported data.
  if (mode !== "issues") {
    after.rows = after.rows.filter((row) => !(row[0] === "TR-1008" && row[5] === "Sydney"));
    after.rows.find((row) => row[0] === "TR-1003")[3] = "39.95";
  }
  if (mode === "schema") {
    after.columns.pop();
    for (const row of after.rows) row.pop();
  }
  display(before, createCopy(after), "SKU", [], mode);
}
function download(data, file) {
  const type = file.endsWith(".json") ? "application/json" : "text/csv;charset=utf-8";
  const blob = new Blob([data], { type });
  if (file.startsWith("corrected-")) {
    set(
      "download-note",
      blob.size > MAX_SNAPSHOT_BYTES
        ? "This download exceeds the 512 KiB replay limit. Keep a smaller export for Quality Gates."
        : "",
    );
  }
  const a = node("a");
  a.href = URL.createObjectURL(blob);
  a.download = (active.mode ? "sample-" : "") + file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function confirmDiscard() {
  return (
    !active?.copy.edits.length ||
    window.confirm("Discard all working copy edits? Download the current file first to keep a copy.")
  );
}

// Guard the actual replacement, so cancelling the file picker leaves edits intact.
el("compare-form").addEventListener(
  "submit",
  (event) => {
    if (!confirmDiscard()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },
  { capture: true },
);
filePicker((a, b, key, names) => {
  display(a, createCopy(b), key, names);
  requestAnimationFrame(() => el("review").focus());
});
for (const b of document.querySelectorAll("[data-case]"))
  b.addEventListener("click", () => {
    if (confirmDiscard()) loadSample(b.dataset.case);
  });
el("clear").addEventListener("click", () => {
  if (!confirmDiscard()) return;
  if (sample) {
    loadSample("issues");
    el("import").focus();
  } else window.location.reload();
});
el("search").addEventListener("input", () => filter());
el("status").addEventListener("change", () => filter());
el("back").addEventListener("click", () => el("list").querySelector('[aria-pressed="true"]')?.focus());
for (const [id, n] of [
  ["next", 1],
  ["prev", -1],
])
  el(id).addEventListener("click", () => {
    offset += n * pageSize;
    renderPage();
    if (isNarrow()) el("list").querySelector("button")?.focus();
  });
el("show-fields").addEventListener("click", () => showFields(true));
el("show-records").addEventListener("click", () => showFields(false));
el("gaps").addEventListener("click", () => focusStatus("gaps"));
el("inspect").addEventListener("click", () => {
  if (result.counts.invalid) focusStatus("invalid");
  else if (result.status === "hold" || !result.counts.changed) {
    showFields(true);
    el("show-fields").focus();
  } else focusStatus("changed");
});
el("export").addEventListener("click", () => download(diffCsv(result), "snapshot-diff.csv"));
el("save-current").addEventListener("click", () =>
  download(currentCsv(active.after), "corrected-current.csv"),
);
el("save-current-json").addEventListener("click", () =>
  download(currentJson(active.after), "corrected-current.json"),
);
el("print").addEventListener("click", () => window.print());

async function sampleFile(which) {
  const response = await fetch("./assets/catalogue-" + which + ".csv");
  if (!response.ok) throw new Error("No sample data.");
  return parseSnapshot(await response.text());
}
Promise.all(["previous", "current"].map(sampleFile))
  .then((data) => {
    sample = data;
    if (!active) loadSample("issues");
  })
  .catch(() => {
    if (!active)
      set("notice", "Sample files are unavailable. Use Compare my files to check your own exports.");
  });
