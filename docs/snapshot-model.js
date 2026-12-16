/* global TextEncoder */
import { csvRecords } from "./import-readings.js";
import { csvCell } from "./watch-model.js";

export const MAX_SNAPSHOT_BYTES = 512 * 1024;
export const MAX_SNAPSHOT_ROWS = 2000;
export const MAX_SNAPSHOT_COLUMNS = 40;
const MAX_CELL = 4096;

function columnName(raw) {
  const name = raw.trim();
  if (!name) throw new Error("Give every column a name.");
  if (raw.length > MAX_CELL || raw.includes("\0"))
    throw new Error("Use column names of 4096 characters or fewer without null characters.");
  return name;
}

function checkWidth(size) {
  if (size > MAX_SNAPSHOT_COLUMNS) throw new Error("Choose up to 40 columns per snapshot.");
}

function checkLength(size) {
  if (size > MAX_SNAPSHOT_ROWS) throw new Error("Choose up to 2000 rows per snapshot.");
}

function parseCsv(text) {
  const input = csvRecords(text);
  const header = input.next().value;
  if (!header) throw new Error("Add a CSV header or a JSON array of records.");
  checkWidth(header.cells.length);
  const columns = header.cells.map(columnName);
  if (new Set(columns).size !== columns.length) throw new Error("Use each CSV column name only once.");
  const rows = [];
  for (const { record, cells } of input) {
    checkLength(rows.length + 1);
    if (cells.length !== columns.length) {
      throw new Error("CSV record " + record + " needs " + columns.length + " cells to match the header.");
    }
    rows.push(cells);
  }
  return { columns, rows };
}

// In valid JSON consisting only of flat objects, each colon outside a string
// starts one property. JSON.parse alone would silently discard duplicate keys.
function propertyCount(text) {
  let quoted = false;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted && char === "\\") i++;
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === ":") count++;
  }
  return count;
}

function parseJson(text) {
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error("Check the JSON syntax. Use an array of flat objects.");
  }
  if (!Array.isArray(input)) throw new Error("Wrap the JSON records in an array.");
  checkLength(input.length);
  const names = new Set();
  let properties = 0;
  const sparseRows = input.map((record, i) => {
    const label = "JSON record " + (i + 1);
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error(label + " must be a flat object.");
    }
    const cells = new Map();
    for (const [raw, value] of Object.entries(record)) {
      properties++;
      const name = columnName(raw);
      if (cells.has(name)) throw new Error(label + " repeats a column name.");
      names.add(name);
      checkWidth(names.size);
      if (value !== null && typeof value === "object")
        throw new Error(label + " contains a nested value. Flatten it first.");
      if (
        typeof value === "number" &&
        (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
      ) {
        throw new Error(label + " has a number outside the safe range. Quote long identifiers as text.");
      }
      const cell = value === null ? "" : String(value);
      if (cell.length > MAX_CELL || cell.includes("\0"))
        throw new Error(label + " needs cells of 4096 characters or fewer without null characters.");
      cells.set(name, cell);
    }
    return cells;
  });
  if (propertyCount(text) !== properties)
    throw new Error("Use each JSON property name only once per record.");
  const columns = [...names];
  return { columns, rows: sparseRows.map((row) => columns.map((name) => row.get(name) ?? "")) };
}

export function parseSnapshot(text) {
  if (typeof text !== "string") throw new Error("Supply CSV or JSON text.");
  if (text.length > MAX_SNAPSHOT_BYTES || new TextEncoder().encode(text).length > MAX_SNAPSHOT_BYTES) {
    throw new Error("Use a snapshot of 512 KiB or less.");
  }
  if (text.includes("\0")) throw new Error("Save the snapshot as UTF-8 text without null characters.");
  const source = text.replace(/^\uFEFF/, "");
  return /^\s*(?:\[|\{)/.test(source) ? parseJson(source) : parseCsv(source);
}

function infer(value) {
  if (/^(?:true|false)$/i.test(value)) return "boolean";
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value)))
    return "number";
  return "text";
}

function profile(snapshot, index) {
  const types = new Set();
  let filled = 0;
  if (index === -1) return { type: "absent", types, filled };
  for (const row of snapshot.rows) {
    const value = row[index].trim();
    if (!value) continue;
    filled++;
    types.add(infer(value));
  }
  const type = types.size > 1 ? "mixed" : (types.values().next().value ?? "empty");
  return { type, types, filled };
}

function inspectFields(before, after, reasons) {
  const names = new Set([...before.columns, ...after.columns]);
  return [...names].map((name) => {
    const beforeIndex = before.columns.indexOf(name);
    const afterIndex = after.columns.indexOf(name);
    const a = profile(before, beforeIndex);
    const b = profile(after, afterIndex);
    let state = "stable";
    if (beforeIndex < 0) state = "added";
    else if (afterIndex < 0) {
      state = "removed";
      reasons.push(name + " is missing from the new snapshot.");
    } else {
      const newType = a.types.size > 0 && [...b.types].some((type) => !a.types.has(type));
      const newBlanks = a.filled > 0 && a.filled === before.rows.length && b.filled < after.rows.length;
      const coverageChanged = a.filled * after.rows.length !== b.filled * before.rows.length;
      if (newType) {
        const label = (profile) =>
          profile.type === "mixed" ? "mixed (" + [...profile.types].sort().join(", ") + ")" : profile.type;
        reasons.push(name + " changed type from " + label(a) + " to " + label(b) + ".");
      }
      if (newBlanks) reasons.push(name + " now has blank values.");
      if (newType || coverageChanged || a.type !== b.type) state = "changed";
    }
    return {
      name,
      state,
      beforeIndex,
      afterIndex,
      beforeType: a.type,
      afterType: b.type,
      beforeFilled: a.filled,
      afterFilled: b.filled,
    };
  });
}

function indexRows(snapshot, key, duplicates) {
  const position = snapshot.columns.indexOf(key);
  const byId = new Map();
  const indexed = snapshot.rows.map((row, i) => {
    const id = row[position]?.trim() ?? "";
    if (id && byId.has(id)) duplicates.add(id);
    if (id) byId.set(id, row);
    return { id, row, number: i + 1 };
  });
  return { indexed, byId, missing: position < 0 };
}

export function compareSnapshots(before, after, key) {
  if (!key || (!before.columns.includes(key) && !after.columns.includes(key))) {
    throw new Error("Choose a key column from the supplied snapshots.");
  }
  const counts = { added: 0, removed: 0, changed: 0, unchanged: 0, invalid: 0 };
  const records = [];
  const reasons = [];
  if (!before.rows.length) reasons.push("The previous snapshot has no rows to compare.");
  else if (after.rows.length * 4 <= before.rows.length * 3) reasons.push("Row count fell by at least 25%.");
  const fields = inspectFields(before, after, reasons);
  const shared = fields.filter(
    (field) => field.name !== key && field.beforeIndex >= 0 && field.afterIndex >= 0,
  );
  const duplicates = new Set();
  const previous = indexRows(before, key, duplicates);
  const current = indexRows(after, key, duplicates);
  const missing = previous.missing || current.missing;
  if (missing) reasons.push("Both snapshots need the key column " + key + ".");
  const blank = previous.indexed.some((entry) => !entry.id) || current.indexed.some((entry) => !entry.id);
  if (!missing && blank) reasons.push("Some rows have a blank key.");
  if (duplicates.size) reasons.push("Duplicate keys prevent a unique match.");

  // Never pair arbitrary duplicates. Include every affected row from both
  // sides in the review, including unique counterparts of repeated keys.
  for (const side of [current, previous]) {
    const isCurrent = side === current;
    for (const { id, row, number } of side.indexed) {
      if (missing || !id || duplicates.has(id)) {
        const problem = missing ? "Missing key column" : !id ? "Blank key" : "Duplicate key";
        const issue = problem + " · " + (isCurrent ? "current" : "previous") + " row " + number;
        records.push({
          id,
          status: "invalid",
          before: isCurrent ? null : row,
          after: isCurrent ? row : null,
          changes: [],
          issue,
        });
      } else if (isCurrent) {
        const old = previous.byId.get(id) ?? null;
        const changes = old
          ? shared
              .filter((field) => old[field.beforeIndex] !== row[field.afterIndex])
              .map((field) => field.name)
          : [];
        const status = !old ? "added" : changes.length ? "changed" : "unchanged";
        records.push({ id, status, before: old, after: row, changes });
      } else if (!current.byId.has(id)) {
        records.push({ id, status: "removed", before: row, after: null, changes: [] });
      }
    }
  }
  for (const record of records) counts[record.status]++;
  return { status: reasons.length ? "hold" : "pass", reasons, counts, fields, records };
}

export function diffCsv(result) {
  const headers = ["Status", "ID", "ChangedCount", "Issue"];
  const blank = {};
  for (const side of ["before", "after"]) {
    const index = side + "Index";
    const columns = result.fields.filter((field) => field[index] >= 0).sort((a, b) => a[index] - b[index]);
    blank[side] = columns.map(() => "");
    for (const field of columns) headers.push((side === "before" ? "Before " : "After ") + field.name);
  }
  const lines = [
    headers,
    ...result.records.map((record) => [
      record.status,
      record.id,
      record.changes.length,
      record.issue ?? "",
      ...(record.before ?? blank.before),
      ...(record.after ?? blank.after),
    ]),
  ];
  return lines.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
