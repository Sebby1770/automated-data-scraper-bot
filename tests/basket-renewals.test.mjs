import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { planBasket } from "../docs/basket-model.js";
import { renewals, renewalCalendar } from "../docs/basket-renewals.js";

const rules = { asOf: "2028-02-29", maxAge: 2, currency: "AUD", quantity: 1 };
function quote(sku, supplier, extra = {}) {
  return {
    sku,
    title: "Product " + sku,
    variant: "Standard",
    supplier,
    currency: "AUD",
    observed: "2028-02-29",
    expires: "2028-03-10",
    stock: "50",
    pack: "1",
    freight: "0",
    price: "9",
    role: "current",
    ...extra,
  };
}
const rows = [
  quote("A", "First"),
  quote("A", "Second", { role: "offer", price: "3", expires: "2028-02-29" }),
  quote("A", "Third", { role: "offer", price: "7" }),
  quote("B", "First", { observed: "2028-02-27", expires: "2028-02-29" }),
];
const due = (data, settings = rules) => renewals(planBasket(data, settings), settings);

describe("Renewal dates", () => {
  it("uses only the reference and selected quotes, once per row, in last valid day order", () => {
    expect(due(rows)).toEqual([
      {
        sku: "A",
        row: 2,
        role: "offer",
        title: "Product A",
        supplier: "Second",
        lastDay: "2028-02-29",
        reason: "expiry",
      },
      {
        sku: "B",
        row: 4,
        role: "current",
        title: "Product B",
        supplier: "First",
        lastDay: "2028-02-29",
        reason: "both",
      },
      {
        sku: "A",
        row: 1,
        role: "current",
        title: "Product A",
        supplier: "First",
        lastDay: "2028-03-02",
        reason: "age",
      },
    ]);
  });
  it("omits held, invalid, expired and zero-quantity lines but keeps active references with no feasible order", () => {
    const data = [
      ...rows,
      quote("C", "First", { expires: "2028-02-28" }),
      quote("C", "Second", { role: "offer", price: "1" }),
      quote("D", "First", { price: "" }),
      quote("E", "First"),
    ];
    const settings = { ...rules, unavailable: ["First"], quantities: [{ sku: "E", quantity: 0 }] };
    const result = planBasket(data, settings);
    expect(result.plan).toBeNull();
    expect(renewals(result, settings).map((item) => item.row)).toEqual([4, 1]);
    expect(due(data, { ...settings, unavailable: ["Second"] }).map((item) => item.row)).toEqual([4, 1, 3]);
    expect(due(rows, { ...rules, asOf: "2028-03-03" })).toEqual([]);
  });
  it("handles zero age, missing titles and the upper supported calendar boundary", () => {
    expect(due([quote("A", "First", { title: "" })], { ...rules, maxAge: 0 })[0]).toMatchObject({
      title: "A",
      lastDay: "2028-02-29",
      reason: "age",
    });
    const last = "9999-12-31";
    expect(
      due([quote("A", "First", { observed: last, expires: last })], { ...rules, asOf: last })[0],
    ).toMatchObject({ lastDay: last, reason: "expiry" });
    expect(() => renewals(planBasket(rows, rules), { ...rules, maxAge: -1 })).toThrow();
  });
});

const stamp = new Date("2028-02-29T16:45:06.987+11:00");
const unfold = (body) => body.replaceAll("\r\n ", "");
const ids = (body) => unfold(body).match(/^UID:.+$/gm);
describe("Renewal calendar", () => {
  it("emits one transparent all-day event per date with stable IDs and UTC timestamps", () => {
    const entries = due(rows);
    const body = renewalCalendar(entries, stamp);
    expect(body.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(body.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(true);
    expect(body.match(/^BEGIN:VEVENT$/gm)).toHaveLength(2);
    expect(body.match(/^TRANSP:TRANSPARENT$/gm)).toHaveLength(2);
    expect(body.match(/^DURATION:P1D$/gm)).toHaveLength(2);
    expect(body.match(/^DTSTAMP:20280229T054506Z$/gm)).toHaveLength(2);
    expect(body.match(/^DTSTART;VALUE=DATE:.+$/gm)).toEqual([
      "DTSTART;VALUE=DATE:20280229",
      "DTSTART;VALUE=DATE:20280302",
    ]);
    expect(body.match(/^SUMMARY:.+$/gm)).toEqual(["SUMMARY:Review 2 quotes", "SUMMARY:Review 1 quote"]);
    expect(unfold(body)).toContain("Product A (A) · Second\\nProduct B (B) · First");
    expect(new Set(ids(body)).size).toBe(2);
    expect(ids(renewalCalendar([...entries].reverse()))).toEqual(ids(body));
    expect(ids(renewalCalendar(entries.slice(1)))[0]).not.toEqual(ids(body)[0]);
    expect(renewalCalendar([{ ...entries[0], lastDay: "9999-12-31" }])).toContain(
      "DTSTART;VALUE=DATE:99991231",
    );
  });
  it("escapes imported text, blocks injected properties and folds on UTF-8 boundaries", () => {
    const title = "😀中é".repeat(75);
    const supplier = "Firm, 1;2\\3\r\nBEGIN:VALARM\nATTACH:payload\u0000\u2028END:VEVENT";
    const text = renewalCalendar([{ ...due(rows)[0], title, supplier, sku: "a\rURL:bad" }], stamp);
    expect(text.replaceAll("\r\n", "")).not.toMatch(/[\p{Cc}\u2028]/u);
    expect(text).not.toMatch(/^(?:BEGIN:VALARM|ATTACH:|URL:)/m);
    expect(text.match(/^END:VEVENT$/gm)).toHaveLength(1);
    expect(unfold(text)).toContain(
      title + " (a URL:bad) · Firm\\, 1\\;2\\\\3 BEGIN:VALARM ATTACH:payload END:VEVENT",
    );
    for (const line of text.split("\r\n")) {
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
      expect(Buffer.from(line).toString()).toBe(line);
    }
  });
  it("fails before exporting malformed dates, incomplete records or bad timestamps", () => {
    const example = due(rows)[0];
    for (const lastDay of ["2027-02-29", "0000-01-01", "2028-02-29\nEND:VEVENT", null])
      expect(() => renewalCalendar([{ ...example, lastDay }])).toThrow(/date/);
    expect(() => renewalCalendar([])).toThrow(/no quote/i);
    expect(() => renewalCalendar([example, { ...example, supplier: "" }])).toThrow(/name/);
    expect(() => renewalCalendar([example], new Date(NaN))).toThrow(/timestamp/);
    expect(() => renewalCalendar([example], new Date("+010000-01-01"))).toThrow(/timestamp/);
  });
});
