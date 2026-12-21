/* global Blob, document, Option, TextDecoder, URL, setTimeout */
import { MAX_SNAPSHOT_BYTES, parseSnapshot } from "./snapshot-model.js";
import {
  defaultColumns,
  inspectSupply,
  mapSupply,
  parseSupplyTemplate,
  supplyHeaders,
} from "./supply-mapping.js";

const el = (id) => document.getElementById(id);
const labels = {
  ...supplyHeaders,
  title: "Title (optional)",
  pack: "Units per pack",
  price: "Pack price",
  stock: "Stock in units",
};
const keys = Object.keys(labels);

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

async function readLocal(file) {
  if (file.size > MAX_SNAPSHOT_BYTES) throw new Error("Choose a file of 512 KiB or less.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error("Choose a readable UTF-8 file.");
  }
}

function download(template) {
  const json = JSON.stringify(template, null, 2) + "\n";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  link.download = "supplier-mapping-v1.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function preview(rows) {
  const { current, offers, incomplete, unpaired } = inspectSupply(rows);
  const issues = [];
  if (incomplete)
    issues.push(incomplete + (incomplete === 1 ? " row" : " rows") + " with missing fields or unknown roles");
  if (unpaired)
    issues.push(
      unpaired +
        (unpaired === 1 ? " SKU needs" : " SKUs need") +
        " one current supplier and at least one offer",
    );
  el("supply-preflight").textContent =
    current +
    " current · " +
    offers +
    (offers === 1 ? " offer" : " offers") +
    (issues.length ? " · " + issues.join(" · ") : "");
  el("supply-preflight").classList.toggle("attention", !!issues.length);
  const sample = rows.slice(0, 10);
  el("supply-preview-count").textContent = "Preview · " + sample.length + " of " + rows.length;
  el("supply-data").replaceChildren(
    ...sample.map((row, i) => {
      const tr = document.createElement("tr");
      const number = element("th", i + 1);
      number.scope = "row";
      tr.append(number);
      for (const key of keys) {
        const td = element("td", row[key].trim() ? row[key] : "—");
        if (!row[key].trim() && key !== "title") td.className = "blank";
        tr.append(td);
      }
      return tr;
    }),
  );
  el("supply-preview").hidden = false;
}

// Only the constant dialog shell is HTML. Headers and cell text always enter
// through Option or textContent, including strings containing literal markup.
export function setupSupplyImport(accept) {
  const modal = el("supply-import");
  modal.innerHTML = `
    <div class="si-head">
      <h2 id="import-title">Import offers<span class="period">.</span></h2>
      <button type="button" class="si-link" id="supply-cancel">Cancel</button>
    </div>
    <p class="si-lede">Choose one CSV or flat JSON file with current prices and supplier offers.
      Your rows stay in this tab.</p>
    <div class="si-drop">
      <div>
        <p id="supply-file-status" role="status"></p>
        <p class="si-tip">UTF-8 · 512 KiB · 2,000 rows · 40 columns</p>
      </div>
      <label class="si-pick" for="supply-file">
        <span id="supply-choose">Choose file</span>
        <input id="supply-file" type="file" accept=".csv,.json,text/csv,application/json" autofocus>
      </label>
    </div>
    <p id="supply-file-error" role="alert"></p>
    <div class="si-format">
      <details id="supply-help">
        <summary>How to format the file</summary>
        <p>Use one row per supplier and SKU. Give each SKU one <b>current</b> row and one or more <b>offer</b> rows.
          Use the same variant and currency for comparable offers. Keep IDs with leading zeroes as text.</p>
        <p>Use whole units for pack size and stock. Give the price for one pack and freight for that SKU
          in the same currency. Use plain decimal amounts and dates in YYYY-MM-DD format.</p>
      </details>
      <a href="./assets/supplier-offers.csv" download>Sample CSV ↓</a>
    </div>
    <section id="supply-columns" aria-labelledby="columns-title" hidden>
      <div class="si-head">
        <h3 id="columns-title">Match columns</h3>
        <div class="si-tools">
          <label class="si-link" for="columns-file">Load mapping
            <input id="columns-file" type="file" accept=".json,application/json"></label>
          <button type="button" class="si-link" id="columns-save">Save mapping</button>
          <button type="button" class="si-link" id="columns-reset">Reset</button>
        </div>
      </div>
      <p class="si-tip" id="columns-status" role="status"></p>
      <div id="supply-selectors"></div>
      <p id="columns-error" role="alert"></p>
      <section id="supply-preview" aria-labelledby="supply-preview-count" hidden>
        <h3 id="supply-preview-count"></h3>
        <p id="supply-preflight" role="status"></p>
        <div class="si-sheet" role="region" aria-label="Mapped rows. Scroll to see all fields." tabindex="0">
          <table aria-labelledby="supply-preview-count">
            <thead><tr id="supply-headings"><th scope="col">#</th></tr></thead>
            <tbody id="supply-data"></tbody>
          </table>
        </div>
      </section>
    </section>
    <div id="supply-confirm" hidden>
      <p>Import replaces the offers currently on the desk.</p>
      <button type="button" class="button" id="supply-apply" disabled>Import offers →</button>
    </div>
  `;
  for (const key of keys) {
    const heading = element("th", supplyHeaders[key]);
    heading.scope = "col";
    el("supply-headings").append(heading);
  }
  let snapshot, staged, template;
  let sequence = 0;

  function invalidate() {
    staged = template = null;
    el("columns-save").disabled = el("supply-apply").disabled = true;
    el("columns-error").textContent = "";
    el("supply-preview").hidden = true;
    el("supply-data").replaceChildren();
  }

  function clear() {
    sequence++;
    snapshot = null;
    invalidate();
    el("supply-file").value = el("columns-file").value = "";
    el("supply-columns").hidden = el("supply-confirm").hidden = true;
    el("supply-selectors").replaceChildren();
    el("supply-file-error").textContent = "";
    el("columns-status").textContent =
      el("supply-preflight").textContent =
      el("supply-preview-count").textContent =
        "";
    el("supply-choose").textContent = "Choose file";
    el("supply-file-status").textContent = "Drop a file here";
  }

  function validate() {
    sequence++;
    invalidate();
    const columns = {};
    const selected = keys.map((key) => el("column-" + key).value);
    keys.forEach((key, i) => {
      const name = selected[i];
      const invalid = name ? selected.indexOf(name) !== selected.lastIndexOf(name) : key !== "title";
      el("column-" + key).setAttribute("aria-invalid", String(invalid));
      if (name) columns[key] = name;
    });
    try {
      if (snapshot.columns.length < keys.length - 1) {
        throw new Error("This file needs at least 11 columns. Only Title is optional.");
      }
      const mapping = { version: 1, columns };
      const rows = mapSupply(snapshot, mapping);
      preview(rows);
      staged = rows;
      template = mapping;
      el("columns-save").disabled = el("supply-apply").disabled = false;
    } catch (error) {
      el("columns-error").textContent = error.message;
    }
  }

  function showColumns(columns) {
    for (const key of keys) el("column-" + key).value = columns[key] ?? "";
    validate();
  }

  function resetColumns() {
    el("columns-status").textContent = "Check each match. Saved mappings include column names only.";
    showColumns(defaultColumns(snapshot.columns));
  }

  function buildColumns() {
    for (const key of keys) {
      const select = document.createElement("select");
      const label = element("label", labels[key]);
      label.htmlFor = select.id = "column-" + key;
      select.append(
        new Option(key === "title" ? "Skip title" : "Choose column", ""),
        ...snapshot.columns.map((name) => new Option(name, name)),
      );
      label.append(select);
      el("supply-selectors").append(label);
    }
    el("supply-columns").hidden = el("supply-confirm").hidden = false;
    resetColumns();
  }

  async function loadFile(file) {
    clear();
    const job = sequence;
    el("supply-file-status").textContent = "Checking file locally…";
    try {
      const text = await readLocal(file);
      if (job !== sequence || !modal.open) return;
      const data = parseSnapshot(text);
      if (!data.rows.length) throw new Error("Include at least one row of supplier data.");
      snapshot = data;
      el("supply-file-status").textContent =
        data.rows.length +
        (data.rows.length === 1 ? " row" : " rows") +
        " · " +
        data.columns.length +
        " columns";
      el("supply-choose").textContent = "Change file";
      buildColumns();
    } catch (error) {
      if (job !== sequence) return;
      clear();
      el("supply-file-error").textContent = error.message;
    }
  }

  el("load-supply").addEventListener("click", () => {
    clear();
    el("supply-help").open = false;
    modal.showModal();
    modal.scrollTop = 0;
  });
  el("supply-cancel").addEventListener("click", () => modal.close());
  modal.addEventListener("close", () => {
    if (!modal.open) clear();
  });
  el("supply-file").addEventListener("change", () => {
    const file = el("supply-file").files[0];
    if (file) loadFile(file);
  });
  const drop = modal.querySelector(".si-drop");
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    const files = event.dataTransfer.files;
    if (files.length === 1) return loadFile(files[0]);
    clear();
    el("supply-file-error").textContent = "Choose one file at a time.";
  });
  el("supply-selectors").addEventListener("change", () => {
    el("columns-status").textContent = "Custom mapping. Saved mappings include column names only.";
    validate();
  });
  el("columns-reset").addEventListener("click", resetColumns);
  el("columns-file").addEventListener("change", async () => {
    const file = el("columns-file").files[0];
    if (!file || !snapshot) return;
    el("columns-file").value = "";
    const job = ++sequence;
    invalidate();
    el("columns-status").textContent = "Checking mapping…";
    try {
      const text = await readLocal(file);
      if (job !== sequence || !modal.open) return;
      const next = parseSupplyTemplate(text);
      // Validate the entire file against the current schema before changing
      // any selectors. A partial match must never enable an old import.
      mapSupply(snapshot, next);
      el("columns-status").textContent = "Version 1 mapping loaded. Check the preview before importing.";
      showColumns(next.columns);
    } catch (error) {
      if (job !== sequence) return;
      el("columns-status").textContent = "Mapping not applied. Reset or adjust the columns to continue.";
      el("columns-error").textContent = error.message;
    }
  });
  el("columns-save").addEventListener("click", () => {
    if (template) download(template);
  });
  el("supply-apply").addEventListener("click", () => {
    if (!staged) return;
    const rows = staged;
    modal.close();
    accept(rows);
  });
}
