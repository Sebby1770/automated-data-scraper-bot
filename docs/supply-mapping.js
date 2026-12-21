/* global TextEncoder */
import { MAX_SNAPSHOT_BYTES } from "./snapshot-model.js";

export const supplyHeaders = {
  sku: "SKU",
  title: "Title",
  variant: "Variant",
  supplier: "Supplier",
  currency: "Currency",
  pack: "Pack",
  price: "Price",
  freight: "Freight",
  stock: "Stock",
  observed: "Observed",
  expires: "Expires",
  role: "Role",
};
const fields = Object.keys(supplyHeaders);

export function defaultColumns(headers) {
  const columns = {};
  for (const [key, name] of Object.entries(supplyHeaders)) {
    const matches = headers.filter((header) => header.toLowerCase() === name.toLowerCase());
    if (headers.includes(name)) columns[key] = name;
    else if (matches.length === 1) columns[key] = matches[0];
  }
  return columns;
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validate(template) {
  if (
    !record(template) ||
    !Object.hasOwn(template, "version") ||
    template.version !== 1 ||
    !Object.hasOwn(template, "columns") ||
    !record(template.columns) ||
    Object.keys(template).length !== 2
  ) {
    throw new Error("Choose a version 1 supplier mapping with a columns object.");
  }
  const { columns } = template;
  if (Object.keys(columns).some((key) => !Object.hasOwn(supplyHeaders, key))) {
    throw new Error("This mapping includes an unknown supplier field.");
  }
  const used = new Map();
  for (const key of fields) {
    if (key === "title" && !Object.hasOwn(columns, key)) continue;
    const name = Object.hasOwn(columns, key) ? columns[key] : null;
    if (typeof name !== "string" || !name.trim() || name.includes("\0")) {
      throw new Error("Choose a column for " + supplyHeaders[key] + ".");
    }
    if (used.has(name)) {
      throw new Error("Use separate columns for " + used.get(name) + " and " + supplyHeaders[key] + ".");
    }
    used.set(name, supplyHeaders[key]);
  }
}

// JSON.parse accepts repeated keys. Count property separators outside strings
// to reject ambiguous versions or mappings, including escaped key spellings.
function propertyCount(text) {
  let count = 0,
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === "\\") i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ":") count++;
  }
  return count;
}

export function parseSupplyTemplate(text) {
  if (
    typeof text !== "string" ||
    text.length > MAX_SNAPSHOT_BYTES ||
    new TextEncoder().encode(text).length > MAX_SNAPSHOT_BYTES
  ) {
    throw new Error("Use a JSON mapping of 512 KiB or less.");
  }
  let template;
  try {
    template = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Check the JSON syntax in the supplier mapping.");
  }
  validate(template);
  if (propertyCount(text) !== 2 + Object.keys(template.columns).length) {
    throw new Error("Use each mapping key only once.");
  }
  return template;
}

// Fail on a changed schema before ranking. Data issues stay on their original
// rows for the ranking engine to explain, including missing or repeated IDs.
export function mapSupply(snapshot, template = { version: 1, columns: defaultColumns(snapshot.columns) }) {
  if (!snapshot.rows.length) throw new Error("Include at least one row of supplier data.");
  validate(template);
  const index = fields.map((key) => {
    if (!Object.hasOwn(template.columns, key)) return -1;
    const column = snapshot.columns.indexOf(template.columns[key]);
    if (column < 0)
      throw new Error("The mapped column for " + supplyHeaders[key] + " is missing from this file.");
    return column;
  });
  return snapshot.rows.map((row) => Object.fromEntries(fields.map((key, i) => [key, row[index[i]] ?? ""])));
}

export function inspectSupply(rows) {
  const counts = { current: 0, offers: 0, incomplete: 0, unpaired: 0 };
  const roles = new Map();
  for (const row of rows) {
    const sku = row.sku.trim();
    const role = row.role.trim().toLowerCase();
    const group = roles.get(sku) ?? { current: 0, offers: 0 };
    if (role === "current") {
      counts.current++;
      group.current++;
    } else if (role === "offer") {
      counts.offers++;
      group.offers++;
    }
    if (fields.some((k) => k !== "title" && !row[k].trim()) || !["current", "offer"].includes(role)) {
      counts.incomplete++;
    }
    if (sku) roles.set(sku, group);
  }
  for (const group of roles.values()) {
    if (group.current !== 1 || group.offers === 0) counts.unpaired++;
  }
  return counts;
}
