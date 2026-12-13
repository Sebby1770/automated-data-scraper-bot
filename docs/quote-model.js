import { calculateOutcome, parseMoney, formatMoney } from "./landed-cost.js";
import { csvCell } from "./watch-model.js";

export function quantityOf(value) {
  return /^\d{1,3}$/.test(value) && Number(value) > 0 && Number(value) <= 100 ? Number(value) : 0;
}

export function orderFrom(row, controls) {
  function terms(prefix, product, available) {
    const amount = (key) => {
      const n = parseMoney(controls[prefix + "-" + key]);
      return n !== null && n <= 99999999 ? n : null;
    };
    return {
      unit: amount("price"),
      freight: amount("freight"),
      pack: quantityOf(controls[prefix + "-pack"]),
      currency: "GBP",
      product,
      available,
    };
  }
  return {
    quantity: quantityOf(controls.quantity),
    baseline: terms("base", row.event, true),
    offer: terms("offer", row.edition ? row.event : row.event + "-other", row.stock),
  };
}

export function billFor(order, raw) {
  const estimate = calculateOutcome(order);
  if (estimate.status !== "estimated") return null;
  const fee = parseMoney(raw.replace(/^-/, ""));
  if (fee === null || fee > 99999999) return null;
  const adjustment = raw.startsWith("-") ? -fee : fee;
  const invoiceTotal = estimate.offerTotal + adjustment;
  if (invoiceTotal < 0) return null;
  return { adjustment, invoiceTotal, result: calculateOutcome({ ...order, invoiceTotal }) };
}

// Compute whole packs at every quantity. A supplier can lose its advantage
// again immediately after a pack boundary, so a linear extrapolation is unsafe.
export function curveFor(order) {
  if (calculateOutcome(order).status !== "estimated") return [];
  return Array.from({ length: 100 }, (_, i) => calculateOutcome({ ...order, quantity: i + 1 }).estimated);
}

export function comparisonCsv(row, order, bill) {
  const result = calculateOutcome(order);
  if (result.status !== "estimated") throw new Error("Resolve the comparison before exporting.");
  const pounds = (minor) => (minor == null ? "" : Number((minor / 100).toFixed(2)));
  const lines = [
    [
      "Sample",
      "Event",
      "Book",
      "Currency",
      "Copies",
      "CurrentPackPrice",
      "CurrentPackSize",
      "CurrentPacks",
      "CurrentDelivery",
      "CurrentTotal",
      "NewPackPrice",
      "NewPackSize",
      "NewPacks",
      "NewDelivery",
      "QuotedTotal",
      "EstimatedSaving",
      "InvoiceAdjustment",
      "InvoiceTotal",
      "InvoiceSaving",
    ],
    [
      "Synthetic",
      row.event,
      row.book,
      "GBP",
      order.quantity,
      pounds(order.baseline.unit),
      order.baseline.pack,
      result.baselinePacks,
      pounds(order.baseline.freight),
      pounds(result.baselineTotal),
      pounds(order.offer.unit),
      order.offer.pack,
      result.offerPacks,
      pounds(order.offer.freight),
      pounds(result.offerTotal),
      pounds(result.estimated),
      pounds(bill?.adjustment),
      pounds(bill?.invoiceTotal),
      pounds(bill?.result.verified),
    ],
  ];
  return lines.map((line) => line.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
export const money = (minor) => formatMoney(minor, "GBP");
export const copies = (n) => n + " " + (n === 1 ? "copy" : "copies");
