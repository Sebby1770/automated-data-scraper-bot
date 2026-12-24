/* global TextEncoder */
import { MAX_SNAPSHOT_BYTES, parseSnapshot } from "./snapshot-model.js";
import { validateBasketSettings } from "./basket-model.js?v=stress";

// Demand replaces the whole list. A product absent from the file must never
// inherit the desk's default quantity, even when the default changes later.
export function parseDemand(text, skus) {
  const { columns, rows } = parseSnapshot(text);
  const code = columns.indexOf("SKU");
  const units = columns.indexOf("Quantity");
  if (code < 0 || units < 0 || !rows.length)
    throw new Error("Supply SKU and Quantity columns and at least one demand row.");
  const quantities = new Map();
  for (const raw of skus) {
    const sku = raw.trim();
    if (sku) quantities.set(sku, null);
  }
  for (const [i, row] of rows.entries()) {
    const sku = row[code].trim();
    const quantity = row[units].trim();
    const label = "Demand row " + (i + 1);
    if (!sku) throw new Error(label + " needs a SKU.");
    if (!quantities.has(sku)) throw new Error(label + " has no matching SKU in this basket.");
    if (quantities.get(sku) !== null) throw new Error(label + " repeats a SKU.");
    if (!/^\d+$/.test(quantity) || Number(quantity) > 10000)
      throw new Error(label + " needs a whole quantity from 0 to 10,000.");
    quantities.set(sku, Number(quantity));
  }
  return Array.from(quantities, ([sku, quantity]) => ({ sku, quantity: quantity ?? 0 }));
}

function checkSize(text) {
  if (
    typeof text !== "string" ||
    text.length > MAX_SNAPSHOT_BYTES ||
    new TextEncoder().encode(text).length > MAX_SNAPSHOT_BYTES
  )
    throw new Error("Use a basket plan of 512 KiB or less.");
}

// The saved file contains identifiers and agreed delivery overrides only.
// Whitelist the fields explicitly so UI state or quote data cannot leak.
export function writePlan(settings) {
  const { asOf, currency, quantity, maxAge, limit, quantities, fees, unavailable } =
    validateBasketSettings(settings);
  const plan = {
    // Older readers must reject a constrained plan rather than silently
    // recommending a supplier the buyer has ruled out.
    version: unavailable ? 2 : 1,
    settings: {
      asOf,
      currency,
      quantity,
      maxAge,
      limit,
      quantities: quantities.map(({ sku, quantity }) => ({ sku, quantity })),
      fees: fees.map(({ supplier, amount }) => ({ supplier, amount })),
      ...(unavailable ? { unavailable } : {}),
    },
  };
  const text = JSON.stringify(plan, null, 2) + "\n";
  checkSize(text);
  return text;
}

function exactKeys(object, keys) {
  return (
    object &&
    typeof object === "object" &&
    !Array.isArray(object) &&
    Object.keys(object).length === keys.length &&
    keys.every((key) => Object.hasOwn(object, key))
  );
}

// Count property separators outside strings in syntactically valid JSON.
// JSON.parse itself drops repeated fields, including escaped duplicates.
function propertyCount(text) {
  let count = 0,
    inString = false;
  for (let i = 0; i < text.length; i++) {
    if (inString && text[i] === "\\") i++;
    else if (text[i] === '"') inString = !inString;
    else if (!inString && text[i] === ":") count++;
  }
  return count;
}

export function readPlan(text) {
  checkSize(text);
  let plan;
  try {
    plan = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Check the JSON syntax in the basket plan.");
  }
  if (!exactKeys(plan, ["version", "settings"]) || ![1, 2].includes(plan.version))
    throw new Error("Choose a version 1 or 2 basket plan with settings.");
  const fields = ["asOf", "currency", "quantity", "maxAge", "limit", "quantities", "fees"];
  if (plan.version === 2) fields.push("unavailable");
  const s = plan.settings;
  if (
    !exactKeys(s, fields) ||
    (plan.version === 2 && !s.unavailable?.length) ||
    !Array.isArray(s.quantities) ||
    !s.quantities.every((q) => exactKeys(q, ["sku", "quantity"])) ||
    !Array.isArray(s.fees) ||
    !s.fees.every((f) => exactKeys(f, ["supplier", "amount"]))
  )
    throw new Error("Use the settings and override fields from an exported basket plan.");
  if (propertyCount(text) !== 2 + fields.length + 2 * (s.quantities.length + s.fees.length))
    throw new Error("Use each basket plan key only once.");
  return validateBasketSettings(s);
}
