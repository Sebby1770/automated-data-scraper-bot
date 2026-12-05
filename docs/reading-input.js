import { MAX_CSV_BYTES, parseReadingsCsv } from "./import-readings.js";
import { sources } from "./watch-model.js";

export function createReadingInput(root, onDatasetChanged) {
  const input = root.querySelector("#csv-file");
  const text = root.querySelector("#csv-text");
  const apply = root.querySelector("#apply-csv");
  const restore = root.querySelector("#restore-samples");
  const status = root.querySelector("#import-status");
  const imports = new Map();
  let sourceId;
  let request = 0;

  function current() {
    return imports.get(sourceId);
  }

  function report(message, error = false) {
    status.textContent = message;
    status.classList.toggle("import-error", error);
  }

  function updateBadge() {
    const rows = current().rows;
    root.querySelector("#dataset-badge").textContent = rows
      ? rows.length + (rows.length === 1 ? " imported record" : " imported records")
      : "Using sample data";
    restore.hidden = !rows;
  }

  function select(id) {
    request += 1;
    sourceId = id;
    if (!imports.has(id)) imports.set(id, { text: "", rows: null });
    const source = sources[id];
    const currency = id === "books" ? " (GBP)" : id === "quotes" ? " (USD)" : "";
    const headers = source.columns.join(",");
    root.querySelector("#csv-format").textContent =
      "Required columns: " + source.columns.join(", ") + currency + ".";
    text.placeholder = headers + "\n" + source.rows[0].join(",");
    text.value = current().text;
    text.removeAttribute("aria-invalid");
    input.value = "";
    apply.disabled = !text.value.trim();
    report("");
    updateBadge();
  }

  function importText(csv) {
    const rows = parseReadingsCsv(sourceId, csv);
    imports.set(sourceId, { text: csv, rows });
    text.value = csv;
    text.removeAttribute("aria-invalid");
    apply.disabled = false;
    updateBadge();
    onDatasetChanged();
    report("Preview updated with " + rows.length + (rows.length === 1 ? " record." : " records."));
  }

  text.addEventListener("input", () => {
    request += 1;
    current().text = text.value;
    apply.disabled = !text.value.trim();
    text.removeAttribute("aria-invalid");
    report("");
  });
  apply.addEventListener("click", () => {
    request += 1;
    try {
      importText(text.value);
    } catch (error) {
      report(error.message, true);
      text.setAttribute("aria-invalid", "true");
    }
  });
  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;
    const ticket = ++request;
    input.value = "";
    if (file.size > MAX_CSV_BYTES) {
      report("Choose a CSV file of 128 KiB or less.", true);
      return;
    }
    let csv;
    try {
      csv = await file.text();
    } catch {
      if (ticket === request) report("Could not read this file. Choose it again or paste its contents.", true);
      return;
    }
    if (ticket !== request) return;
    try {
      importText(csv);
    } catch (error) {
      report(error.message, true);
    }
  });
  restore.addEventListener("click", () => {
    imports.delete(sourceId);
    select(sourceId);
    onDatasetChanged();
    report("Sample data restored.");
    input.focus();
  });
  return { select, rows: () => current().rows };
}
