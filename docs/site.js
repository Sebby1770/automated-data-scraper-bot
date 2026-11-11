/* global document, navigator, Blob, URL, setTimeout, window */
"use strict";

const sources = {
  books: {
    heading: "Flag a book price",
    label: "Maximum price (GBP)",
    unit: "£",
    initial: "35",
    columns: ["Book", "Price"],
    field: "price",
    operator: "<=",
    ruleName: "Book within budget",
    rows: [
      ["The Long Coast", 42],
      ["Field Notes", 24.5],
      ["Crossing Lines", 35],
      ["A Map of Rain", 38.75],
    ],
    config: {
      id: "books",
      type: "html",
      label: "Travel books",
      url: "https://books.toscrape.com/catalogue/category/books/travel_2/index.html",
      itemSelector: "article.product_pod",
      idFields: ["title", "url"],
      fields: {
        title: { selector: "h3 a", attr: "title" },
        price: { selector: ".price_color", transform: "price" },
        url: { selector: "h3 a", attr: "href", transform: "absolute_url" },
      },
    },
  },
  news: {
    heading: "Find a headline",
    label: "Headline contains",
    unit: "",
    initial: "housing",
    columns: ["Headline", "Feed"],
    field: "title",
    operator: "contains",
    ruleName: "Headline keyword match",
    rows: [
      ["Local housing survey opens", "Housing"],
      ["Mortgage rates hold steady", "Housing"],
      ["New housing data published", "Housing"],
      ["Planning review begins", "Housing"],
    ],
    config: {
      id: "housing",
      type: "rss",
      label: "HousingWire",
      url: "https://www.housingwire.com/feed/",
    },
  },
  quotes: {
    heading: "Watch a closing price",
    label: "Minimum close (USD)",
    unit: "$",
    initial: "250",
    columns: ["Observation", "Close"],
    field: "close",
    operator: ">=",
    ruleName: "Closing price threshold",
    rows: [
      ["Monday", 244.13],
      ["Tuesday", 249.72],
      ["Wednesday", 251.2],
      ["Thursday", 252.37],
    ],
    config: {
      id: "quotes",
      type: "stooq",
      label: "TSLA quote",
      symbol: "tsla.us",
    },
  },
};

const byId = (id) => document.getElementById(id);
const input = byId("rule-value");
const saved = new Map();
let active = "books";

function currentRule() {
  const source = sources[active];
  const text = input.value.trim();
  if (source.operator === "contains") return text || null;
  const number = input.valueAsNumber;
  return text && Number.isFinite(number) && number >= 0 ? number : null;
}

function renderReadings() {
  const source = sources[active];
  const value = currentRule();
  const valid = value !== null;
  const isText = source.operator === "contains";
  input.setAttribute("aria-invalid", String(!valid));
  byId("rule-error").textContent = valid
    ? ""
    : isText
      ? "Enter a keyword."
      : "Enter a number of zero or more.";
  byId("download").disabled = !valid;
  let matches = 0;
  const rows = source.rows.map(([name, observation]) => {
    const match =
      valid &&
      (isText
        ? name.toLowerCase().includes(value.toLowerCase())
        : source.operator === "<="
          ? observation <= value
          : observation >= value);
    if (match) matches++;
    const row = document.createElement("tr");
    row.insertCell().textContent = name;
    row.insertCell().textContent = isText
      ? observation
      : source.unit + observation.toFixed(2);
    const status = document.createElement("span");
    status.className = match ? "match" : "quiet";
    status.textContent = valid ? (match ? "Match" : "Quiet") : "—";
    row.insertCell().append(status);
    return row;
  });
  byId("readings").replaceChildren(...rows);
  byId("summary").textContent = valid
    ? matches + " of " + rows.length + " match"
    : "Waiting for rule";
}

function chooseSource(id) {
  const source = sources[id];
  active = id;
  byId("rule-title").textContent = source.heading;
  byId("rule-label").textContent = source.label;
  byId("col-name").textContent = source.columns[0];
  byId("col-value").textContent = source.columns[1];
  byId("unit").textContent = source.unit;
  input.type = source.operator === "contains" ? "text" : "number";
  if (input.type === "number") {
    input.min = "0";
    input.step = "any";
  }
  input.value = saved.get(id) ?? source.initial;
  renderReadings();
}

function downloadConfig() {
  const source = sources[active];
  const value = currentRule();
  if (value === null) return;
  const condition = { field: source.field, operator: source.operator, value };
  // JSON flow values are valid YAML. Quoting arbitrary keywords keeps downloads parseable.
  const yaml = [
    "settings:",
    "  runIntervalSeconds: 600",
    "sources:",
    "  - " + JSON.stringify(source.config),
    "rules:",
    "  - name: " + JSON.stringify(source.ruleName),
    "    source: " + source.config.id,
    "    all:",
    "      - " + JSON.stringify(condition),
    "notifiers:",
    "  - type: console",
    "    enabled: true",
    "",
  ].join("\n");
  const url = URL.createObjectURL(
    new Blob([yaml], { type: "application/yaml" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "config.yml";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.querySelectorAll('input[name="channel"]').forEach((radio) => {
  radio.addEventListener("change", () => chooseSource(radio.value));
});
input.addEventListener("input", () => {
  saved.set(active, input.value);
  renderReadings();
});
input.setAttribute("aria-describedby", "rule-error");
byId("rule-form").addEventListener("submit", (event) => event.preventDefault());
byId("download").addEventListener("click", downloadConfig);
chooseSource(document.querySelector('input[name="channel"]:checked').value);
byId("console").hidden = false;

const copyButton = byId("copy");
copyButton.hidden = false;
copyButton.addEventListener("click", async () => {
  const command = byId("commands");
  try {
    await navigator.clipboard.writeText(command.textContent);
    copyButton.textContent = "Copied";
    byId("copy-status").textContent = "Setup commands copied.";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(command);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copyButton.textContent = "Press ⌘C or Ctrl+C";
    byId("copy-status").textContent =
      "Commands selected. Use your copy shortcut.";
  }
});
