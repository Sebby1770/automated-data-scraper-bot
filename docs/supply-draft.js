/* global TextEncoder */
import { calculateOutcome } from "./landed-cost.js";
import { csvCell } from "./watch-model.js";

const headers = [
  "Source",
  "Order",
  "Line",
  "Revision",
  "CaseID",
  "Title",
  "Product",
  "Quantity",
  "Currency",
  "BaselineUnit",
  "BaselinePack",
  "BaselineFreight",
  "OfferUnit",
  "OfferPack",
  "OfferFreight",
  "Invoice",
  "InvoiceTotal",
  "Cancelled",
];
const encoder = new TextEncoder();
const byteLength = (text) => encoder.encode(text).length;
const record = (values) => values.map(csvCell).join(",") + "\r\n";

// Source + order + SKU identify a purchase. Reject unsafe identifiers rather
// than letting CSV protection insert an apostrophe into the ledger key.
function label(value, name, limit = 100) {
  const text = value.trim();
  if (!text || text.length > limit || /[\p{Cc}\p{Cs}]/u.test(text))
    throw new Error("Check " + name + ". Use plain text up to " + limit + " characters.");
  if (csvCell(text).startsWith("\"'") && !text.startsWith("'"))
    throw new Error("Check " + name + ". A spreadsheet may read the first character as a formula.");
  return text;
}

function amount(minor) {
  return String(Math.floor(minor / 100)) + "." + String(minor % 100).padStart(2, "0");
}
function quote(line) {
  return {
    product: line.sku,
    currency: line.currency,
    pack: line.pack,
    unit: line.price,
    freight: line.freight,
    available: true,
  };
}

export function orderBuckets(groups) {
  const batches = new Map();
  for (const group of groups) {
    if (group.status !== "switch" || !group.winner || !group.current)
      throw new Error("Review the shortlist. Only eligible switches can be exported.");
    const supplier = group.winner.supplier,
      currency = group.currency;
    const key = JSON.stringify([supplier, currency]);
    if (!batches.has(key)) batches.set(key, { supplier, currency, groups: [] });
    batches.get(key).groups.push(group);
  }
  return [...batches.values()];
}

export function draftLines(bucket, quantity, sample) {
  const seen = new Set();
  return bucket.groups.map((group) => {
    const { current, winner, saving, sku, currency, variant } = group;
    const ref = "data row " + winner.row;
    label(sku, "SKU on " + ref);
    if (seen.has(sku)) throw new Error("Duplicate SKU on " + ref + ". Select each product once.");
    seen.add(sku);
    const title = label(
      [sample ? "Sample" : "", group.title || sku, variant, current.supplier + " → " + winner.supplier]
        .filter(Boolean)
        .join(" · "),
      "combined title, variant and suppliers on " + ref,
      400,
    );
    const check = calculateOutcome({ quantity, baseline: quote(current), offer: quote(winner) });
    if (
      group.status !== "switch" ||
      current.role !== "current" ||
      winner.role !== "offer" ||
      bucket.supplier !== winner.supplier ||
      bucket.currency !== currency ||
      [current, winner].some(
        (line) =>
          line.sku !== sku || line.currency !== currency || line.variant !== variant || line.issues.length,
      ) ||
      check.status !== "estimated" ||
      check.estimated !== saving ||
      !(saving > 0) ||
      check.baselineTotal !== current.total ||
      check.offerTotal !== winner.total ||
      check.baselinePacks !== current.packs ||
      check.offerPacks !== winner.packs
    )
      throw new Error("Terms for " + ref + " have changed. Review the shortlist again.");
    const fields = [
      sku,
      1,
      "",
      title,
      sku,
      quantity,
      currency,
      amount(current.price),
      current.pack,
      amount(current.freight),
      amount(winner.price),
      winner.pack,
      amount(winner.freight),
      "",
      "",
      "No",
    ];
    return {
      sku,
      title,
      packs: winner.packs,
      pack: winner.pack,
      planned: winner.total,
      baseline: current.total,
      saving,
      fields,
    };
  });
}

// The private importer accepts up to 500 lines and 96 KiB per preview.
// Repeat the header in every file and count bytes after CSV escaping.
export function draftFiles(lines, source, order) {
  if (!lines.length) throw new Error("Select at least one switch.");
  const keys = [label(source, "source"), label(order, "order number")];
  const header = record(headers);
  const headerBytes = byteLength(header);
  const files = [];
  for (const line of lines) {
    const row = record([...keys, ...line.fields]);
    const bytes = byteLength(row);
    let file = files.at(-1);
    if (!file || file.count >= 500 || file.bytes + bytes > 96 * 1024) {
      file = { csv: header, count: 0, bytes: headerBytes };
      files.push(file);
    }
    file.csv += row;
    file.bytes += bytes;
    file.count++;
  }
  return files;
}
