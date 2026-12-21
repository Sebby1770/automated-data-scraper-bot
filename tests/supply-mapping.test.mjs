import { describe, expect, it } from "vitest";
import { parseSnapshot } from "../docs/snapshot-model.js";
import {
  defaultColumns,
  inspectSupply,
  mapSupply,
  parseSupplyTemplate,
  supplyHeaders,
} from "../docs/supply-mapping.js";

const headers = Object.values(supplyHeaders);
const product = [
  "0012",
  "Canvas tee",
  "Blue",
  "West",
  "AUD",
  "2",
  "12.50",
  "4",
  "6",
  "2026-01-01",
  "2026-01-02",
  "current",
];
const csv = (rows) => parseSnapshot([headers, ...rows].map((row) => row.join(",")).join("\n"));
const snapshot = csv([product]);
const file = (columns, version = 1) => JSON.stringify({ version, columns });

describe("Offline supplier mappings", () => {
  it("preserves leading zeros, raw text, ordering, duplicates and malformed offer evidence", () => {
    const bad = [...product];
    bad[0] = "";
    bad[6] = "-bad";
    bad[11] = " offer ";
    const rows = mapSupply(csv([product, bad, product]));
    expect(rows[0]).toMatchObject({ sku: "0012", title: "Canvas tee", price: "12.50" });
    expect(rows[1]).toMatchObject({ sku: "", role: " offer ", price: "-bad" });
    expect(rows[2]).toEqual(rows[0]);
    expect(inspectSupply(rows)).toEqual({ current: 2, offers: 1, incomplete: 1, unpaired: 1 });
  });

  it("infers unique case-only headings and allows an omitted title on flat JSON rows", () => {
    const [entry] = mapSupply(snapshot);
    delete entry.title;
    const json = parseSnapshot(JSON.stringify([entry, { ...entry, sku: "0013", role: "OFFER" }]));
    const mapped = mapSupply(json);
    expect(mapped[0].title).toBe("");
    expect(mapped[1].sku).toBe("0013");
    expect(inspectSupply(mapped)).toEqual({ current: 1, offers: 1, incomplete: 0, unpaired: 2 });
  });

  it("never guesses between ambiguous aliases or silently ignores a missing mapped field", () => {
    const names = defaultColumns(["Sku", "sKu", "PRICE", "Shipping"]);
    expect(names).toEqual({ price: "PRICE" });
    expect(() => mapSupply({ ...snapshot, columns: headers.slice(1) })).toThrow(/SKU/);
    expect(() =>
      mapSupply(snapshot, { version: 1, columns: { ...supplyHeaders, title: "Missing" } }),
    ).toThrow(/Title/);
    expect(() => mapSupply(snapshot, { version: 1, columns: { ...supplyHeaders, sku: "sku" } })).toThrow(
      /SKU/,
    );
    expect(() => mapSupply(csv([]))).toThrow(/at least one/);
  });

  it("replays a downloaded mapping against a different column order with extras", () => {
    const { title, ...columns } = supplyHeaders;
    expect(title).toBe("Title");
    const named = { ...columns, sku: "__proto__", price: 'B: "offer" \\ price', freight: "<delivery>" };
    const template = parseSupplyTemplate("\uFEFF" + file(named));
    const chosen = [
      "Freight",
      "Role",
      named.price,
      named.sku,
      "Other",
      named.freight,
      "Stock",
      "Supplier",
      "Currency",
      "Pack",
      "Observed",
      "Expires",
      "Variant",
    ];
    const row = chosen.map((name) => (name === "Other" ? "ignore" : name));
    const [result] = mapSupply({ columns: chosen, rows: [row] }, template);
    expect(result).toEqual({ ...named, title: "" });
    expect(Object.hasOwn(result, "Other")).toBe(false);
    expect(Object.hasOwn(result, "__proto__")).toBe(false);
  });

  it("counts row incompleteness once and reports SKU groups missing a unique baseline or offer", () => {
    const [base] = mapSupply(snapshot);
    const offer = { ...base, role: "offer", supplier: "East" };
    const bad = { ...offer, price: "", pack: "", role: "other", sku: "B" };
    expect(inspectSupply([base, offer])).toEqual({ current: 1, offers: 1, incomplete: 0, unpaired: 0 });
    expect(inspectSupply([base, base, offer, bad])).toEqual({
      current: 2,
      offers: 1,
      incomplete: 1,
      unpaired: 2,
    });
  });

  it("rejects incompatible mappings without disclosing pasted file values", () => {
    const valid = file(supplyHeaders);
    for (const text of [
      "private-token",
      valid.replace('"version":', '"version":0,"version":'),
      valid.replace('"sku":', '"s\\u006bu":"private-token","sku":'),
      file({ ...supplyHeaders, unknown: "private-token" }),
      file({ ...supplyHeaders, pack: "private-token", sku: "private-token" }),
      file({ ...supplyHeaders, price: 1 }),
      file({ ...supplyHeaders, price: "  " }),
      file({ ...supplyHeaders, price: undefined }),
      file({ ...supplyHeaders, title: null }),
      file(supplyHeaders, 2),
      file(null),
      file([]),
      JSON.stringify({ version: 1, columns: supplyHeaders, note: "private-token" }),
      valid + "世".repeat(180000),
    ]) {
      expect(() => parseSupplyTemplate(text)).toThrow(/^(?!.*private-token)/);
    }
  });
});
