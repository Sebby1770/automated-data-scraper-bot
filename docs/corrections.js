/* global document, TextDecoder */
import { exampleSeries, mapSnapshot, replay } from "./gate-model.js?v=review";
import { MAX_SNAPSHOT_BYTES, parseSnapshot } from "./snapshot-model.js";
import { compareReplays } from "./run-review.js";

const el = (id) => document.getElementById(id);
const text = (id, value) => {
  el(id).textContent = value;
};
const pad = (n) => String(n).padStart(2, "0");
const runs = (list) => list.map(pad).join(", ");
const verdict = (status) => (status === "pass" ? "Pass" : "Hold");
const rowCount = (total) => total.toLocaleString("en-AU");

function changesText(diff) {
  const changes = [];
  if (diff.released.length) changes.push("Now passing · " + runs(diff.released));
  if (diff.held.length) changes.push("New holds · " + runs(diff.held));
  if (!changes.length) changes.push("No decisions changed");
  if (diff.baselines.length) changes.push("New baselines for · " + runs(diff.baselines));
  return changes.join(". ") + ".";
}
function totals(diff) {
  return rowCount(diff.acceptedBefore) + " → " + rowCount(diff.acceptedAfter);
}
function baseline(entry) {
  return entry.baselineRun ? pad(entry.baselineRun) + " (" + entry.quality.baselineCount + " rows)" : "none";
}
function renderImpact(results, proposed, index) {
  const diff = compareReplays(results, proposed);
  text("fix-total", totals(diff));
  text("fix-impact", changesText(diff));
  const held = proposed[index].quality.checks.filter((check) => check.status === "hold");
  text(
    "fix-reasons",
    held.length
      ? "This replacement is held. " + held.map((c) => c.message).join(" ")
      : "This replacement passes the current checks.",
  );
  const affected = diff.changes.filter(
    (c) => c.run === index + 1 || c.baselineChanged || c.before !== c.after,
  );
  el("fix-steps").replaceChildren(
    ...affected.map((c) => {
      const item = document.createElement("li");
      item.dataset.status = c.after;
      const old = results[c.run - 1],
        next = proposed[c.run - 1];
      const title = document.createElement("b");
      title.textContent = "Run " + pad(c.run);
      const detail = document.createElement("span");
      detail.textContent =
        c.run === index + 1
          ? "Rows " + old.count + " → " + next.count
          : "Baseline " + baseline(old) + " → " + baseline(next);
      const status = document.createElement("strong");
      status.textContent = verdict(c.before) + " → " + verdict(c.after);
      item.append(title, detail, status);
      return item;
    }),
  );
}

// Keep one working version per run, plus the untouched input. Every preview
// uses the entire timeline so a newly passing run can also cause a later hold.
export function setupCorrections({ stop, apply }) {
  const modal = el("correction");
  const picker = el("fix-file");
  const changed = new Set();
  const corrected = exampleSeries(true);
  let original,
    mapping,
    sample,
    state,
    pending,
    ticket = 0;
  function discardPreview() {
    ticket++;
    pending = undefined;
    picker.value = "";
    text("fix-error", "");
    el("fix-preview").hidden = true;
    el("fix-steps").replaceChildren();
    for (const id of ["fix-guide", "fix-impact", "fix-reasons", "fix-total"]) text(id, "");
  }
  function reset(series, fields, isSample) {
    original = series;
    mapping = fields;
    sample = isSample;
    changed.clear();
    discardPreview();
    el("trial").hidden = true;
    text("trial-title", "");
    text("trial-change", "");
  }
  function metadata() {
    if (!changed.size) return undefined;
    const { series, results, contract } = state;
    const diff = compareReplays(replay(original, contract), results);
    return {
      replacedRuns: Array.from(changed, (i) => i + 1).sort((a, b) => a - b),
      originalAccepted: diff.acceptedBefore,
      trialAccepted: diff.acceptedAfter,
      newlyPassing: diff.released,
      newHolds: diff.held,
      baselineChanges: diff.baselines,
      rowsReplaced: Array.from(changed, (i) => series[i].items.length).reduce((a, b) => a + b, 0),
    };
  }
  function render(series, results, contract, selected) {
    state = { series, results, contract, selected };
    const canTest = !sample || ([2, 5, 6, 8].includes(selected) && !changed.has(selected));
    el("test-fix").hidden = !canTest;
    text("test-fix", sample ? "Test corrected sample" : "Test replacement");
    el("trial").hidden = !changed.size;
    if (!changed.size) return;
    const report = metadata();
    text(
      "trial-title",
      "Trial replay · Replaced " + (changed.size === 1 ? "run " : "runs ") + runs(report.replacedRuns),
    );
    text(
      "trial-change",
      rowCount(report.originalAccepted) +
        " → " +
        rowCount(report.trialAccepted) +
        " rows available to rules. " +
        changesText({
          released: report.newlyPassing,
          held: report.newHolds,
          baselines: report.baselineChanges,
        }),
    );
    text("undo-trial", "Restore run " + pad(Array.from(changed).at(-1) + 1));
    el("reset-trial").hidden = changed.size < 2;
  }
  function preview(replacement) {
    const { series, results, contract, selected } = state;
    const candidate = series.slice();
    candidate[selected] = replacement;
    renderImpact(results, replay(candidate, contract), selected);
    pending = candidate;
    el("fix-preview").hidden = false;
  }
  el("test-fix").addEventListener("click", () => {
    stop();
    discardPreview();
    text("correction-title", "Test run " + pad(state.selected + 1));
    text(
      "fix-guide",
      sample
        ? "Compare the current sample with a second synthetic export for this run. All later runs are checked again."
        : "Use a complete export with " +
            [mapping.key, mapping.metric].filter(Boolean).join(" and ") +
            ". Up to 512 KiB. This file stays in your browser.",
    );
    el("fix-label").hidden = sample;
    if (sample) preview(corrected[state.selected]);
    modal.showModal();
  });
  picker.addEventListener("change", async () => {
    const file = picker.files[0];
    const job = ++ticket;
    pending = undefined;
    el("fix-preview").hidden = true;
    text("fix-error", "");
    if (!file) return;
    try {
      if (file.size > MAX_SNAPSHOT_BYTES) throw new Error("Choose a file of 512 KiB or less.");
      const buffer = await file.arrayBuffer();
      if (job !== ticket || !modal.open) return;
      const snapshot = parseSnapshot(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
      for (const key of [mapping.key, mapping.metric]) {
        if (key && !snapshot.columns.includes(key)) throw new Error("Missing column · " + key);
      }
      preview(mapSnapshot({ name: file.name, snapshot }, mapping));
    } catch (error) {
      if (job === ticket) text("fix-error", error.message);
    }
  });
  el("dismiss-fix").addEventListener("click", () => modal.close());
  modal.addEventListener("close", () => {
    if (!modal.open) discardPreview();
  });
  el("apply-fix").addEventListener("click", () => {
    if (!pending) return;
    const index = state.selected;
    changed.delete(index);
    changed.add(index);
    const candidate = pending;
    modal.close();
    apply(candidate, index);
  });
  el("undo-trial").addEventListener("click", () => {
    const index = Array.from(changed).at(-1);
    if (index === undefined) return;
    changed.delete(index);
    const candidate = state.series.slice();
    candidate[index] = original[index];
    apply(candidate, index);
  });
  el("reset-trial").addEventListener("click", () => {
    changed.clear();
    apply(original, state.selected);
  });
  return { reset, render, metadata, active: () => changed.size > 0 };
}
