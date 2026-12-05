import { describeRule, previewRows, ruleValue } from "./watch-model.js";

// Evaluate both rules on the current records, including duplicate names.
export function compareRules(source, baseline, draft, records) {
  if (ruleValue(source, draft) === null) return null;
  const before = previewRows(source, baseline, records);
  const after = previewRows(source, draft, records);
  const result = { gained: [], lost: [], retained: 0 };
  after.forEach(({ name, match }, index) => {
    if (before[index].match === match) {
      if (match) result.retained += 1;
    } else {
      result[match ? "gained" : "lost"].push(name);
    }
  });
  return result;
}

export function createRuleComparison(root) {
  root.innerHTML = `
    <div class="compare-head">
      <h3>Compare rules</h3>
      <button class="compare-action" type="button">Pin current rule</button>
    </div>
    <p class="compare-baseline"></p>
    <div class="compare-output" aria-live="polite" aria-atomic="true">
      <dl class="compare-metrics" hidden>
        <div><dt>Gained</dt><dd data-count="gained">0</dd></div>
        <div><dt>Lost</dt><dd data-count="lost">0</dd></div>
        <div><dt>Still match</dt><dd data-count="retained">0</dd></div>
      </dl>
      <ul class="compare-changes" aria-label="Changed readings" hidden></ul>
      <p class="compare-error" hidden>Enter a valid rule to compare its matches.</p>
    </div>`;
  const button = root.querySelector(".compare-action");
  const note = root.querySelector(".compare-baseline");
  const metrics = root.querySelector(".compare-metrics");
  const changes = root.querySelector(".compare-changes");
  const error = root.querySelector(".compare-error");
  const baselines = new Map();
  let currentSource;
  let currentDraft;
  let currentRecords;

  function update(source, draft, records) {
    currentSource = source;
    currentDraft = draft;
    currentRecords = records;
    const baseline = baselines.get(source);
    const valid = ruleValue(source, draft) !== null;
    button.disabled = !baseline && !valid;
    button.textContent = baseline ? "Clear pin" : "Pin current rule";
    note.textContent = baseline
      ? "Pinned rule · " + describeRule(source, baseline)
      : "Pin this rule, then edit it to see which readings change.";
    error.hidden = !baseline || valid;
    metrics.hidden = !baseline || !valid;
    changes.hidden = true;
    if (metrics.hidden) return;

    const { gained, lost, retained } = compareRules(source, baseline, draft, records);
    metrics.querySelector('[data-count="gained"]').textContent = gained.length;
    metrics.querySelector('[data-count="lost"]').textContent = lost.length;
    metrics.querySelector('[data-count="retained"]').textContent = retained;
    const entries = [];
    for (const [change, names] of [["gained", gained], ["lost", lost]]) {
      for (const name of names) {
        const entry = root.ownerDocument.createElement("li");
        entry.dataset.change = change;
        const label = root.ownerDocument.createElement("span");
        label.textContent = change === "gained" ? "Gained" : "Lost";
        entry.append(label, " " + name);
        entries.push(entry);
      }
    }
    changes.replaceChildren(...entries);
    changes.hidden = entries.length === 0;
  }

  button.addEventListener("click", () => {
    if (baselines.has(currentSource)) {
      baselines.delete(currentSource);
    } else {
      // The form mutates its draft on input, so pin the comparison values by copy.
      baselines.set(currentSource, { operator: currentDraft.operator, value: currentDraft.value });
    }
    update(currentSource, currentDraft, currentRecords);
  });
  return update;
}
