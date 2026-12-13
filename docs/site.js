/* global document, navigator, Blob, URL, setTimeout, window */
import {
  sources,
  comparisons,
  intervals,
  destinations,
  operatorsFor,
  defaultDraft,
  ruleValue,
  previewRows,
  describeRule,
  createConfig,
  toYaml,
  restoreState,
  resultsCsv,
} from "./watch-model.js";
import { calculateOutcome, formatMoney } from "./landed-cost.js";
import { createRuleComparison } from "./compare.js";
import { createReadingInput } from "./reading-input.js";

const byId = (id) => document.getElementById(id);
const storageKey = "scraper-bot.watch-desk.v1";
let savedState;
try {
  savedState = window.localStorage.getItem(storageKey);
} catch {
  /* Storage may be unavailable in private sessions. */
}
const state = restoreState(savedState);
const updateComparison = createRuleComparison(byId("rule-compare"));
let generatedYaml = "";
let visibleRows = [];
const pageSize = 12;
let page = 0;
const readingInput = createReadingInput(byId("import-details"), () => {
  page = 0;
  render();
  byId("action-status").textContent = "";
});

function save() {
  try {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({ version: 1, ...state }),
    );
    byId("save-status").textContent = "Saved on this device";
  } catch {
    byId("save-status").textContent =
      "Settings will last until you leave this page.";
  }
}

function formattedValue(source, value) {
  return source.unit ? source.unit + value.toFixed(2) : value;
}

function renderReadings(source, rows, value) {
  const matching = rows.filter((row) => row.match);
  visibleRows = byId("matches-only").checked ? matching : rows;
  const imported = Boolean(readingInput.rows());
  const pages = Math.ceil(visibleRows.length / pageSize);
  page = Math.min(page, Math.max(0, pages - 1));
  const start = page * pageSize;
  const pageRows = visibleRows.slice(start, start + pageSize);
  byId("reading-pages").hidden = pages <= 1;
  byId("page-indicator").textContent = pages ? "Page " + (page + 1) + " of " + pages : "";
  byId("previous-page").disabled = page === 0;
  byId("next-page").disabled = page + 1 >= pages;
  byId("row-count").textContent = pages > 1
    ? "Showing " + (start + 1) + "–" + (start + pageRows.length) + " of " + visibleRows.length
    : imported ? "Imported records" : "Sample records";
  byId("dataset-label").textContent = imported ? "Your CSV readings" : "Sample readings";
  byId("hero-label").textContent = imported ? "CSV alert preview" : "Sample alert";
  byId("summary").textContent =
    value === null
      ? "Waiting for a rule"
      : matching.length + " of " + rows.length + " match";
  byId("rule-summary").textContent = describeRule(
    state.active,
    state.drafts[state.active],
  );
  byId("export-csv").disabled = !visibleRows.length || value === null;
  const strip = byId("match-strip");
  strip.classList.toggle("aggregate", rows.length > 24);
  strip.style.setProperty("--match-percent", (100 * matching.length / rows.length) + "%");
  strip.replaceChildren(...(rows.length > 24 ? [] : rows).map((row) => {
    const segment = document.createElement("span");
    segment.classList.toggle("matched", row.match);
    return segment;
  }));
  const scale =
    Math.max(
      ...rows.map((row) => Number(row.observation) || 0),
      Number(value) || 0,
      1,
    );
  const elements = pageRows.map((row) => {
    const tr = document.createElement("tr");
    tr.classList.toggle("is-match", row.match);
    const title = document.createElement("th");
    title.scope = "row";
    title.textContent = row.name;
    tr.append(title);
    const observation = tr.insertCell();
    const amount = document.createElement("span");
    amount.textContent = formattedValue(source, row.observation);
    observation.append(amount);
    if (source.unit) {
      const track = document.createElement("span");
      track.className = "value-track";
      track.setAttribute("aria-hidden", "true");
      const fill = document.createElement("span");
      fill.style.width = (row.observation / scale / 1.1) * 100 + "%";
      track.append(fill);
      if (value !== null) {
        const marker = document.createElement("i");
        marker.style.left = (value / scale / 1.1) * 100 + "%";
        track.append(marker);
      }
      observation.append(track);
    }
    const result = document.createElement("span");
    result.className = row.match ? "match" : "quiet";
    result.textContent = value === null ? "—" : row.match ? "Match" : "Quiet";
    tr.insertCell().append(result);
    return tr;
  });
  if (!elements.length) {
    const empty = document.createElement("tr");
    const cell = empty.insertCell();
    cell.colSpan = 3;
    cell.className = "empty-state";
    cell.textContent =
      value === null
        ? "Enter a rule value to preview matching readings."
        : "No matching readings. Adjust your rule or turn off “Matches only”.";
    elements.push(empty);
  }
  byId("readings").replaceChildren(...elements);
  const first = matching[0];
  byId("alert-message").textContent = first
    ? first.name +
      (source.unit ? " · " + formattedValue(source, first.observation) : "")
    : value === null
      ? "Your alert will appear here."
      : "This rule is quiet.";
  byId("alert-rule").textContent = first
    ? describeRule(state.active, state.drafts[state.active]) +
      (matching.length > 1
        ? " · " +
          (matching.length - 1) +
          " more match" +
          (matching.length > 2 ? "es" : "")
        : "")
    : "Adjust the rule to see an example notification.";
  byId("alert-message").parentElement.classList.toggle(
    "has-match",
    Boolean(first),
  );
  byId("hero-message").textContent = byId("alert-message").textContent;
}

function renderSetup() {
  const mode = document.querySelector('input[name="run-mode"]:checked').value;
  const commands = {
    test: "npm run scrape:once -- --config config.yml --dry-run",
    watch: "npm run scrape:watch -- --config config.yml",
    dashboard: "npm run dev",
  };
  const notes = {
    test: "Dry runs report matches in the terminal.",
    watch: "Keep the process running to receive alerts. Press Ctrl+C to stop.",
    dashboard: "Open http://localhost:5173 after the server starts.",
  };
  const descriptions = {
    test: "Test your configuration with a dry run to inspect matches before sending alerts.",
    watch:
      "The bot checks at your configured interval and sends matching alerts through your chosen channel.",
    dashboard:
      "Open the local dashboard to manage sources, inspect results and test rules.",
  };
  byId("commands").textContent = commands[mode];
  byId("terminal-note").textContent = notes[mode];
  byId("setup-description").textContent = descriptions[mode];
  byId("copy").textContent = "Copy commands";
}

function render() {
  const source = sources[state.active];
  const draft = state.drafts[state.active];
  const records = readingInput.rows() ?? source.rows;
  const value = ruleValue(state.active, draft);
  const valid = value !== null;
  byId("rule-value").setAttribute("aria-invalid", String(!valid));
  byId("rule-error").textContent = valid
    ? ""
    : source.unit
      ? "Enter a number of zero or more."
      : "Enter a keyword.";
  for (const id of ["copy-config", "download"]) byId(id).disabled = !valid;
  const slider = byId("threshold-range");
  const maximum = Math.max(
    state.active === "quotes" ? 400 : 60,
    Number(value) || 0,
    ...(source.unit ? records.map(([, observation]) => observation) : []),
  );
  slider.max = maximum;
  slider.value = valid && source.unit ? value : 0;
  slider.disabled = !valid;
  byId("range-min").textContent = source.unit + "0";
  byId("range-max").textContent = source.unit + maximum;
  byId("alert-channel").textContent = destinations[draft.destination].label;
  byId("export-summary").textContent =
    "Check every " +
    intervals[draft.interval] +
    " · Alerts to " +
    destinations[draft.destination].label;
  const env = destinations[draft.destination].env;
  byId("credential-note").textContent = env
    ? "Create a .env file in the project folder and replace these placeholders with your " +
      destinations[draft.destination].label +
      " credentials."
    : "Terminal alerts appear where you run the bot.";
  byId("environment").hidden = !env;
  byId("environment-values").textContent = env;
  byId("setup-notifier").hidden = !env;
  byId("setup-notifier").textContent = env
    ? "For " +
      destinations[draft.destination].label +
      " alerts, add the environment variables shown in “Review configuration” to your local .env file."
    : "";
  renderReadings(source, previewRows(state.active, draft, records), value);
  updateComparison(state.active, draft, records);
  generatedYaml = valid ? toYaml(createConfig(state.active, draft)) + "\n" : "";
  byId("config-preview").textContent =
    generatedYaml || "Enter a valid rule value to generate your configuration.";
  byId("copy-config").textContent = "Copy YAML";
}

function chooseSource(id) {
  state.active = id;
  page = 0;
  readingInput.select(id);
  const source = sources[id];
  const draft = state.drafts[id];
  document.querySelector('input[name="channel"][value="' + id + '"]').checked =
    true;
  byId("rule-title").textContent = source.heading;
  byId("source-kind").textContent = {
    books: "HTML source",
    news: "RSS source",
    quotes: "Stooq source",
  }[id];
  byId("operator-label").textContent = source.unit
    ? source.columns[1] + " is"
    : "Headline";
  byId("rule-label").textContent = source.unit
    ? "Threshold (" + (id === "books" ? "GBP" : "USD") + ")"
    : "Keyword";
  byId("col-name").textContent = source.columns[0];
  byId("col-value").textContent = source.columns[1];
  byId("unit").textContent = source.unit;
  const select = byId("operator");
  select.replaceChildren(
    ...operatorsFor(id).map((operator) => {
      const option = document.createElement("option");
      option.value = operator;
      option.textContent = comparisons[operator].label;
      return option;
    }),
  );
  select.value = draft.operator;
  const input = byId("rule-value");
  input.type = source.unit ? "number" : "text";
  input.min = "0";
  input.step = "any";
  input.value = draft.value;
  byId("range-field").hidden = !source.unit;
  byId("interval").value = draft.interval;
  byId("destination").value = draft.destination;
  byId("source-link").textContent = source.config.label;
  byId("source-link").href =
    source.config.url ??
    "https://stooq.com/q/?s=" + encodeURIComponent(source.config.symbol);
  byId("action-status").textContent = "";
  render();
}

function download(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(element, button) {
  try {
    await navigator.clipboard.writeText(element.textContent);
    button.textContent = "Copied";
    byId("action-status").textContent = "Copied to clipboard.";
  } catch {
    if (element.id === "config-preview") byId("config-details").open = true;
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    element.parentElement.focus();
    button.textContent = "Use your copy shortcut";
    byId("action-status").textContent =
      "Text selected. Press ⌘C or Ctrl+C to copy.";
  }
}

document.querySelectorAll('input[name="channel"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    chooseSource(radio.value);
    save();
  });
});
byId("rule-form").addEventListener("submit", (event) => event.preventDefault());
for (const [id, property] of [
  ["rule-value", "value"],
  ["operator", "operator"],
  ["interval", "interval"],
  ["destination", "destination"],
]) {
  byId(id).addEventListener("input", (event) => {
    state.drafts[state.active][property] = event.target.value;
    if (property === "value" || property === "operator") page = 0;
    byId("action-status").textContent = "";
    render();
    save();
  });
}
byId("threshold-range").addEventListener("input", (event) => {
  page = 0;
  state.drafts[state.active].value = event.target.value;
  byId("rule-value").value = event.target.value;
  render();
  save();
});
byId("matches-only").addEventListener("change", () => {
  page = 0;
  render();
});
for (const [id, step] of [["previous-page", -1], ["next-page", 1]]) {
  byId(id).addEventListener("click", () => {
    page += step;
    render();
  });
}
byId("reset").addEventListener("click", () => {
  state.drafts[state.active] = defaultDraft(state.active);
  byId("matches-only").checked = false;
  chooseSource(state.active);
  save();
  byId("action-status").textContent =
    "This watch has been reset to its defaults.";
});
byId("download").addEventListener("click", () => {
  if (!generatedYaml) return;
  download(generatedYaml, "config.yml", "application/yaml");
  byId("action-status").textContent =
    "Configuration downloaded. Save config.yml in your project folder, then follow Quick start.";
});
byId("export-csv").addEventListener("click", () => {
  download(
    resultsCsv(state.active, visibleRows),
    state.active + (readingInput.rows() ? "-imported-readings.csv" : "-sample-readings.csv"),
    "text/csv;charset=utf-8",
  );
  byId("action-status").textContent =
    visibleRows.length + (visibleRows.length === 1 ? " reading exported." : " readings exported.");
});
byId("csv-example").addEventListener("click", () => {
  const id = state.active;
  const rows = previewRows(id, defaultDraft(id));
  download(resultsCsv(id, rows), id + "-example.csv", "text/csv;charset=utf-8");
});
byId("copy-config").addEventListener("click", () =>
  copyText(byId("config-preview"), byId("copy-config")),
);
byId("copy").addEventListener("click", () =>
  copyText(byId("commands"), byId("copy")),
);
byId("copy-install").addEventListener("click", () =>
  copyText(byId("install-commands"), byId("copy-install")),
);
document
  .querySelectorAll('input[name="run-mode"]')
  .forEach((radio) => radio.addEventListener("change", renderSetup));
chooseSource(state.active);
save();
renderSetup();
byId("console").hidden = false;
byId("copy").hidden = false;
byId("run-modes").hidden = false;
byId("copy-install").hidden = false;
byId("hero-reading").hidden = false;


// The landing example and private order ledger use the same cost rules.
const sampleButtons = document.querySelectorAll("[data-copies]");
function showSample(quantity) {
  const shared = { currency: "GBP", product: "E001", pack: 1, available: true };
  const { estimated } = calculateOutcome({
    quantity, baseline: { ...shared, unit: 3200, freight: 0 },
    offer: { ...shared, unit: 2450, freight: 1500 },
  });
  for (const button of sampleButtons) button.setAttribute("aria-pressed", String(Number(button.dataset.copies) === quantity));
  byId("mini-label").textContent = estimated < 0 ? "Extra cost" : estimated === 0 ? "Break-even" : "Estimated saving";
  byId("mini-total").textContent = formatMoney(Math.abs(estimated), "GBP");
  byId("mini-total").classList.toggle("at-loss",estimated < 0);
  byId("open-quote").href = "./quotes.html?event=E001&qty=" + quantity;
}
for (const button of sampleButtons) button.addEventListener("click", () => showSample(Number(button.dataset.copies)));
showSample(10);
