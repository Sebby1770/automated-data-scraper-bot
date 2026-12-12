/* global TextEncoder */
import { sources } from "./watch-model.js";

export const MAX_CSV_BYTES = 128 * 1024;
export const MAX_CSV_ROWS = 200;
const MAX_FIELD_LENGTH = 4096;

// Yield complete CSV records so a newline inside a quoted cell stays in that cell.
export function* csvRecords(text) {
  let cells = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  let record = 1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') {
        field += ch;
      } else if (text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        quoted = false;
        closedQuote = true;
      }
    } else if (ch === ",") {
      cells.push(field);
      field = "";
      closedQuote = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      cells.push(field);
      if (cells.length > 1 || cells[0].trim()) yield { record, cells };
      record += 1;
      cells = [];
      field = "";
      closedQuote = false;
    } else if (closedQuote || (ch === '"' && field.length > 0)) {
      throw new Error(`CSV record ${record} has an unexpected character beside a quote. Use two quotes for a quote inside a cell.`);
    } else if (ch === '"') {
      quoted = true;
    } else {
      field += ch;
    }
    if (field.length > MAX_FIELD_LENGTH) {
      throw new Error(`Shorten the cell in CSV record ${record} to ${MAX_FIELD_LENGTH} characters or fewer.`);
    }
  }
  if (quoted) throw new Error(`Close the quoted cell in CSV record ${record}.`);
  cells.push(field);
  if (cells.length > 1 || cells[0].trim()) yield { record, cells };
}

function readHeader(cells, source) {
  const names = cells.map((value) => value.trim().toLowerCase());
  const indexes = source.columns.map((column) => names.indexOf(column.toLowerCase()));
  if (indexes.includes(-1)) {
    throw new Error(`Include the columns ${source.columns.join(" and ")} in the CSV header.`);
  }
  for (const column of [...source.columns, "Currency"]) {
    const name = column.toLowerCase();
    if (names.indexOf(name) !== names.lastIndexOf(name)) {
      throw new Error(`Use the column name ${column} only once in the CSV header.`);
    }
  }
  return { name: indexes[0], observation: indexes[1], currency: names.indexOf("currency"), length: cells.length };
}

export function parseReadingsCsv(sourceId, text) {
  if (!Object.hasOwn(sources, sourceId)) throw new Error("Choose a watch source before importing readings.");
  if (typeof text !== "string") throw new Error("Choose a CSV file or paste its text.");
  if (text.length > MAX_CSV_BYTES || new TextEncoder().encode(text).length > MAX_CSV_BYTES) {
    throw new Error("Use a CSV of 128 KiB or less.");
  }
  if (text.includes("\u0000")) throw new Error("Save the CSV as UTF-8 text and try again.");
  const source = sources[sourceId];
  const expectedCurrency = { "£": "GBP", "$": "USD" }[source.unit];
  const records = csvRecords(text.replace(/^\uFEFF/, ""));
  const header = records.next().value;
  if (!header) throw new Error(`Add a header with ${source.columns.join(" and ")} and at least one reading.`);
  const columns = readHeader(header.cells, source);
  const rows = [];

  for (const { record, cells } of records) {
    if (rows.length === MAX_CSV_ROWS) throw new Error(`Import up to ${MAX_CSV_ROWS} readings at a time.`);
    if (cells.length !== columns.length) {
      throw new Error(`CSV record ${record} needs ${columns.length} cells to match the header. Quote text that contains a comma.`);
    }
    const name = cells[columns.name];
    let observation = cells[columns.observation];
    if (!name.trim() || !observation.trim()) {
      throw new Error(`Fill in both ${source.columns.join(" and ")} in CSV record ${record}.`);
    }

    if (expectedCurrency) {
      const providedCurrency = cells[columns.currency]?.trim().toUpperCase();
      if (providedCurrency && providedCurrency !== expectedCurrency) {
        throw new Error(`Use ${expectedCurrency} for the Currency in CSV record ${record}.`);
      }
      const amount = observation.trim();
      // Also accept the scientific notation that a numeric cell can acquire on export.
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(amount) || !Number.isFinite(Number(amount))) {
        throw new Error(`Enter a non-negative number without currency symbols for ${source.columns[1]} in CSV record ${record}.`);
      }
      observation = Number(amount);
    }
    rows.push([name, observation]);
  }
  if (rows.length === 0) throw new Error("Add at least one reading below the CSV header.");
  return rows;
}
