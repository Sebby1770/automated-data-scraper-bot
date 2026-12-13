import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "csv-parse/sync";
import { parseCatalogue } from "../docs/replay-model.js";
import { billFor, curveFor, comparisonCsv, orderFrom, quantityOf } from "../docs/quote-model.js";
import { calculateOutcome } from "../docs/landed-cost.js";

const catalogue = parseCatalogue(readFileSync("docs/assets/pricing-replay.csv", "utf8"));
const controls = {
  quantity: "10",
  "base-price": "32.00",
  "base-pack": "1",
  "base-freight": "0.00",
  "offer-price": "24.50",
  "offer-pack": "1",
  "offer-freight": "15.00",
};
const row = catalogue[0],
  order = orderFrom(row, controls);

describe("the public supplier comparison", () => {
  it("remains consistent with every stock and edition check in the catalogue", () => {
    for (const offer of catalogue) {
      const raw = {
        ...controls,
        "base-price": offer.alternative.toFixed(2),
        "offer-price": offer.price.toFixed(2),
      };
      const priced = orderFrom(offer, raw);
      const result = calculateOutcome(priced);
      if (!offer.edition || !offer.stock) {
        expect(result.status).toBe("held");
        expect(curveFor(priced)).toEqual([]);
        expect(billFor(priced, "5.25")).toBeNull();
        expect(() => comparisonCsv(offer, priced)).toThrow();
      } else {
        expect(result.estimated).toBe(
          10 * (Math.round(offer.alternative * 100) - Math.round(offer.price * 100)) - 1500,
        );
        expect(curveFor(priced)[9]).toBe(result.estimated);
      }
    }
  });
  it("preserves step changes and the break-even point", () => {
    expect(curveFor(order).slice(0, 3)).toEqual([-750, 0, 750]);
    const packs = orderFrom(row, { ...controls, "offer-pack": "6", "offer-price": "138.00" });
    expect(curveFor(packs).slice(5, 7)).toEqual([3900, -6700]);
    expect(curveFor(packs)).toHaveLength(100);
  });
  it("holds incomplete prices and quantities and rejects impossible invoice adjustments", () => {
    for (const n of ["", "0", "1.25", "-1", "101", "1e2"]) expect(quantityOf(n)).toBe(0);
    expect(quantityOf("100")).toBe(100);
    for (const amount of ["", "9.999", "-2", "1e2", "1000000"]) {
      const input = orderFrom(row, { ...controls, "offer-freight": amount });
      expect(calculateOutcome(input).status).toBe("held");
    }
    for (const amount of ["", "-260.01", "1.777", "1e2", "--5", "abc"])
      expect(billFor(order, amount)).toBeNull();
    expect(billFor(order, "-260.00").invoiceTotal).toBe(0);
    expect(billFor(order, "-3.50").result.verified).toBe(6350);
  });
  it("exports projected and invoiced savings separately with safe spreadsheet text", () => {
    const bill = billFor(order, "5.00");
    const [record] = parse(comparisonCsv({ ...row, book: "=unsafe" }, order, bill), { columns: true });
    expect(record).toMatchObject({
      Sample: "Synthetic",
      Event: "E001",
      Book: "'=unsafe",
      CurrentTotal: "320",
      QuotedTotal: "260",
      EstimatedSaving: "60",
      InvoiceAdjustment: "5",
      InvoiceTotal: "265",
      InvoiceSaving: "55",
    });
    const [estimate] = parse(comparisonCsv(row, order, null), { columns: true });
    expect(estimate.InvoiceTotal).toBe("");
  });
});
