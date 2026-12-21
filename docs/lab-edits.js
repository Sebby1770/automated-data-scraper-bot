import { csvCell } from "./watch-model.js";

// Each preview is a candidate working copy. The caller can discard it or
// adopt it as-is. Only replaced rows need to be kept in the undo history.
export function createCopy(source) {
  return { source, current: source, origins: source.rows.map((_, i) => i + 1), edits: [] };
}

function indexOfRow(copy, row) {
  // A key (and even the entire row's contents) may be repeated or missing.
  const index = copy.current.rows.indexOf(row);
  if (index < 0) throw new Error("Select a row from the current file.");
  return index;
}

export function originalRow(copy, row) {
  return copy.origins[indexOfRow(copy, row)];
}

function preview(copy, row, next, column) {
  const index = indexOfRow(copy, row);
  const edit = { index, origin: copy.origins[index], previous: row, next, column };
  const rows = copy.current.rows.slice();
  const origins = copy.origins.slice();
  if (next) rows[index] = next;
  else {
    rows.splice(index, 1);
    origins.splice(index, 1);
  }
  return { ...copy, current: { ...copy.current, rows }, origins, edits: [...copy.edits, edit] };
}

export function previewCell(copy, row, column, value) {
  if (!Number.isInteger(column) || column < 0 || column >= copy.current.columns.length)
    throw new Error("Choose a field from the current file.");
  if (typeof value !== "string" || value.length > 4096 || value.includes("\0"))
    throw new Error("Use up to 4,096 characters without null characters.");
  if (value === row[column]) throw new Error("Enter a different value to preview a change.");
  const next = row.slice();
  next[column] = value;
  return preview(copy, row, next, column);
}

export function hasDuplicate(copy, row, key) {
  const column = copy.current.columns.indexOf(key);
  const id = row[column]?.trim();
  return !!id && copy.current.rows.some((other) => other !== row && other[column].trim() === id);
}

export function previewExclusion(copy, row, key) {
  if (!hasDuplicate(copy, row, key)) throw new Error("Only duplicate keys in this file can be excluded.");
  return preview(copy, row, null, null);
}

export function undo(copy) {
  const last = copy.edits.at(-1);
  if (!last) return copy;
  if (copy.edits.length === 1) return createCopy(copy.source);
  const rows = copy.current.rows.slice();
  const origins = copy.origins.slice();
  if (last.next) rows[last.index] = last.previous;
  else {
    rows.splice(last.index, 0, last.previous);
    origins.splice(last.index, 0, last.origin);
  }
  return { ...copy, current: { ...copy.current, rows }, origins, edits: copy.edits.slice(0, -1) };
}

export function currentCsv({ columns, rows }) {
  return [columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// Preserve the comparison's text values, including leading zeroes and
// spreadsheet-sensitive prefixes. A header may be named "__proto__".
export function currentJson({ columns, rows }) {
  return JSON.stringify(rows.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i]]))));
}
