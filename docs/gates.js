/* global document,Blob,URL,ResizeObserver,setTimeout,setInterval,clearInterval */
import {
  initialLimits,
  demo,
  exampleSeries,
  replay,
  contractFor,
  auditSummary,
  settingsYaml,
} from "./gate-model.js?v=review";
import { setupEvidence } from "./evidence.js";
import { setupCorrections } from "./corrections.js";
import { drawTimeline } from "./gate-chart.js";
import { setupFiles } from "./gate-files.js";
const el = (id) => document.getElementById(id);
const set = (id, text) => {
  el(id).textContent = text;
};
const pad = (n) => String(n).padStart(2, "0");
const rows = (n) => n.toLocaleString("en-AU") + (n === 1 ? " row" : " rows");
const limits = { maxDropPercent: "drop", minItems: "min-items", min: "minimum", max: "maximum" };
const title = {
  drop: "Row drop",
  required: "Required",
  duplicate: "Unique IDs",
  volume: "Minimum rows",
  range: "Numeric range",
};
let series, mapping, sample, selected, contract, results, defaults, autoplay;
const review = setupEvidence(stop);
const corrections = setupCorrections({
  stop,
  apply(data, index) {
    series = data;
    selected = index;
    calculate();
    el("evidence").focus();
  },
});
function draw() {
  if (results) drawTimeline(el("chart"), el("bars"), results, contract, selected);
}

function select(index) {
  selected = index;
  const entry = results[selected],
    { quality: q, baselineRun, run, count } = entry;
  const held = q.status === "hold",
    ref = q.baselineCount;
  set("which", "Run " + pad(run) + " / " + pad(results.length));
  el("prev").disabled = index === 0;
  el("next").disabled = index === results.length - 1;
  el("file-name").hidden = sample;
  set("file-name", sample ? "" : entry.name);
  set("count", rows(count));
  set("verdict", held ? "Held" : "Passed");
  el("verdict").classList.toggle("held", held);
  const delta = ref ? (100 * (count - ref)) / ref : null;
  const change =
    delta === null
      ? ""
      : delta === 0
        ? " · No change"
        : " · " + (delta > 0 ? "+" : "−") + Number(Math.abs(delta).toFixed(1)) + "%";
  set(
    "baseline",
    baselineRun
      ? "Run " + pad(baselineRun) + " baseline · " + rows(ref) + change
      : "No accepted baseline yet",
  );
  const failed = q.checks.filter((c) => c.status === "hold");
  let note = held ? "Excluded from history and new alerts." : "Accepted for history and rule evaluation.";
  if (held && failed.some((c) => c.code === "drop"))
    note = "Too few rows. Run " + pad(baselineRun) + " remains the baseline.";
  else if (held && failed.some((c) => c.code === "range"))
    note = "Check " + mapping.metric + " before using this run. No new alerts.";
  else if (held && failed.some((c) => c.code === "duplicate"))
    note = "Repeated identifiers make these rows ambiguous.";
  else if (!held && !baselineRun) note = "First accepted run. Its count becomes the baseline.";
  else if (!held && results[index - 1]?.quality.status === "hold")
    note = "Recovered. This run sets a new baseline.";
  set("explanation", note);
  const checks = el("checks");
  const focusCheck = checks.querySelector("details[open]")?.dataset.key;
  checks.replaceChildren(
    ...q.checks.map((check) => {
      const detail = document.createElement("details");
      detail.className = "check " + check.status;
      detail.dataset.key = check.code;
      const summary = document.createElement("summary");
      const label = document.createElement("span");
      label.textContent = check.field
        ? (check.code === "required" ? "Required · " : "Range · ") + check.field
        : title[check.code];
      const status = document.createElement("b");
      status.textContent = check.status === "pass" ? "Pass" : check.status === "pending" ? "Waiting" : "Hold";
      const text = document.createElement("p");
      text.textContent = check.message + (check.affected ? " " + rows(check.affected) + " affected." : "");
      summary.append(label, status);
      detail.append(summary, text);
      detail.open = check.status === "hold" || focusCheck === check.code;
      return detail;
    }),
  );
  set("announcement", "Run " + run + ". " + rows(count) + ". " + note);
  el("next-hold").disabled = !results.some((r, i) => i !== selected && r.quality.status === "hold");
  review(series, entry, mapping, contract);
  corrections.render(series, results, contract, selected);
  const mode = sample ? "Sample catalogue" : "Local files";
  set("mode", corrections.active() ? mode + " · Trial" : mode);
  draw();
}
function stop() {
  clearInterval(autoplay);
  autoplay = undefined;
  set("play-text", "Play runs");
  el("player-icon").setAttribute("d", "M1 0L11 6 1 12Z");
}
function manual(index) {
  stop();
  if (results && index >= 0 && index < results.length) select(index);
}
el("prev").addEventListener("click", () => manual(selected - 1));
el("next").addEventListener("click", () => manual(selected + 1));
el("next-hold").addEventListener("click", () => {
  for (let offset = 1; offset < results.length; offset++) {
    const index = (selected + offset) % results.length;
    if (results[index].quality.status === "hold") return manual(index);
  }
});
el("play").addEventListener("click", () => {
  if (autoplay) return stop();
  if (!results) return;
  select(0);
  set("play-text", "Pause");
  el("player-icon").setAttribute("d", "M1 0H4V12H1ZM7 0H10V12H7Z");
  autoplay = setInterval(() => {
    select(selected + 1);
    if (selected === results.length - 1) stop();
  }, 1700);
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stop();
});
function calculate() {
  stop();
  const inputs = Object.fromEntries(Object.entries(limits).map(([key, id]) => [key, el(id).value]));
  set("percent", inputs.maxDropPercent + "%");
  let error = "";
  try {
    contract = contractFor(mapping, inputs);
  } catch (e) {
    error = e.message;
  }
  for (const key of ["save-json", "save-yaml", "play", "test-fix", "undo-trial", "reset-trial"])
    el(key).disabled = !!error;
  set("invalid", error);
  for (const id of ["min-items", "minimum", "maximum"]) {
    el(id).setAttribute(
      "aria-invalid",
      String(!el(id).checkValidity() || (!!error && id !== "min-items" && el("min-items").checkValidity())),
    );
  }
  if (error) {
    set("yaml", "Correct the limits to generate settings.");
    set("impact", error + " The chart shows the last valid settings.");
    return;
  }
  results = replay(series, contract);
  const held = results.filter((r) => r.quality.status === "hold");
  const withheld = held.reduce((sum, r) => sum + r.count, 0);
  const total = results.reduce((sum, r) => sum + r.count, 0);
  set("pass-count", results.length - held.length);
  set("hold-count", held.length);
  set("saved-count", withheld.toLocaleString("en-AU"));
  set("run-counts", series.length + " runs · " + rows(total) + " observed");
  const ids = held.map((r) => pad(r.run)).join(", ");
  set(
    "impact",
    held.length
      ? "Held " +
          (ids.includes(",") ? "runs " : "run ") +
          ids +
          ". " +
          rows(total - withheld) +
          " available to rules."
      : "All runs pass. " + rows(total) + " available to rules.",
  );
  set("yaml", settingsYaml(mapping.source, contract));
  select(selected);
}
function reset() {
  for (const [attr, id] of Object.entries(limits)) el(id).value = defaults[attr];
  calculate();
}
function load(data, fields, isSample = false) {
  series = data;
  mapping = fields;
  sample = isSample;
  selected = sample ? 5 : series.length - 1;
  defaults = { ...initialLimits };
  if (!sample) {
    defaults.minItems = 1;
    defaults.min = 0;
    defaults.max = 1000000;
  }
  corrections.reset(data, fields, isSample);
  el("clear").hidden = sample;
  for (const node of document.querySelectorAll(".numeric")) node.hidden = !mapping.metric;
  set("min-label", "Min " + mapping.metric);
  set("max-label", "Max " + mapping.metric);
  const note = sample
    ? "The sample uses book prices in GBP."
    : mapping.metric
      ? "Bounds start at 0 and 1,000,000. Adjust them to match your source."
      : "No numeric field selected.";
  set("field-note", "Required identifier · " + mapping.key + ". " + note);
  el("checks").replaceChildren();
  el("bars").replaceChildren(
    ...series.map((_, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.addEventListener("click", () => manual(i));
      button.addEventListener("keydown", (event) => {
        const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: series.length - 1 }[event.key];
        if (!Number.isInteger(to)) return;
        event.preventDefault();
        if (to < 0 || to >= series.length) return;
        manual(to);
        el("bars").children[to].focus();
      });
      return button;
    }),
  );
  reset();
}

function download(name, data, type) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(new Blob([data], { type }));
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
el("save-json").addEventListener("click", () => {
  const report = auditSummary(results, mapping.source, contract, sample);
  report.trial = corrections.metadata();
  download("quality-report.json", JSON.stringify(report, null, 2) + "\n", "application/json");
});
el("save-yaml").addEventListener("click", () =>
  download("source-checks.yml", settingsYaml(mapping.source, contract), "application/yaml"),
);
for (const id of Object.values(limits)) el(id).addEventListener("input", calculate);
el("reset").addEventListener("click", reset);
el("clear").addEventListener("click", () => {
  load(exampleSeries(), demo, true);
  el("upload").focus();
});
setupFiles(load, stop);
load(exampleSeries(), demo, true);
new ResizeObserver(draw).observe(el("chart"));
