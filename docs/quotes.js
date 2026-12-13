/* global document, window, Option, URL, fetch, Blob, ResizeObserver, setTimeout */
import { calculateOutcome } from "./landed-cost.js";
import { parseCatalogue } from "./replay-model.js";
import { billFor, comparisonCsv, copies, curveFor, money, orderFrom, quantityOf } from "./quote-model.js";

const el = (id) => document.getElementById(id);
const set = (id, value) => {
  el(id).textContent = value;
};
const fields = [
  "quantity",
  "base-price",
  "base-pack",
  "base-freight",
  "offer-price",
  "offer-pack",
  "offer-freight",
];
let catalogue, row, order, result, bill, curve, boundaries;
let preset = "";
const svgNS = "http://www.w3.org/2000/svg";
const currentControls = () => Object.fromEntries(fields.map((id) => [id, el(id).value.trim()]));
const compact = (n) => {
  const v = Math.abs(n / 100);
  const value =
    v >= 1000000
      ? (v / 1000000).toFixed(1) + "m"
      : v >= 1000
        ? (v / 1000).toFixed(1) + "k"
        : v.toFixed(v >= 10 ? 0 : 1).replace(/\.0$/, "");
  return (n < 0 ? "−" : "") + "£" + value;
};

function plot() {
  if (!curve.length) return;
  const canvas = el("chart");
  const width = Math.floor(canvas.getBoundingClientRect().width);
  if (!width) return;
  const height = 172,
    start = width < 360 ? 43 : 57,
    end = width - 14,
    top = 13,
    bottom = height - 28;
  const limit = Math.min(100, Math.max(20, Math.ceil(order.quantity / 10) * 10));
  const data = curve.slice(0, limit);
  const floor = Math.min(0, ...data),
    ceiling = Math.max(0, ...data);
  const span = ceiling - floor || 100;
  const high = ceiling + (ceiling === floor ? 50 : 0);
  const posX = (n) => start + ((n - 1) * (end - start)) / (limit - 1);
  const posY = (n) => top + ((high - n) * (bottom - top)) / span;
  boundaries = { start, end, limit, posX, posY };
  canvas.setAttribute("viewBox", "0 0 " + width + " " + height);
  canvas.replaceChildren();
  function add(tag, attrs = {}, text, parent = canvas) {
    const node = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }
  add("title", { id: "chart-title" }, "Estimated saving by number of copies");
  add(
    "desc",
    { id: "chart-desc" },
    "At " +
      copies(order.quantity) +
      " the difference is " +
      money(result.estimated) +
      ". The chart covers 1 to " +
      limit +
      " copies.",
  );
  const defs = add("defs");
  const gradient = add("linearGradient", { id: "tint", x1: "0", y1: "0", x2: "0", y2: "1" }, undefined, defs);
  for (const [offset, opacity] of [
    [0, 0.23],
    [1, 0.015],
  ])
    add("stop", { offset, "stop-color": "#cefc69", "stop-opacity": opacity }, undefined, gradient);
  for (let i = 0; i <= 4; i++) {
    const val = high - (i / 4) * span,
      y = posY(val);
    add("line", { x1: start, x2: end, y1: y, y2: y, stroke: "#405446", "stroke-dasharray": "2 4" });
    if (i % 2 === 0) add("text", { x: start - 8, y: y + 4, "text-anchor": "end" }, compact(val));
  }
  const step = limit / (width < 380 ? 2 : 4);
  const ticks = [1];
  for (let i = 1; i <= (width < 380 ? 2 : 4); i++) ticks.push(Math.round(i * step));
  for (const q of ticks) {
    const x = posX(q);
    add("line", { x1: x, x2: x, y1: top, y2: bottom, stroke: "#36483b" });
    add("text", { x, y: height - 6, "text-anchor": "middle" }, q);
  }
  const d = data.map((v, i) => (i === 0 ? "M" : "L") + posX(i + 1) + " " + posY(v)).join(" ");
  add("path", {
    d: d + " L" + end + " " + posY(0) + " L" + start + " " + posY(0) + " Z",
    fill: "url(#tint)",
  });
  add("line", {
    x1: start,
    x2: end,
    y1: posY(0),
    y2: posY(0),
    stroke: "#bfd0bd",
    "stroke-width": "1",
    "stroke-dasharray": "5 4",
  });
  add("path", { d, fill: "none", stroke: "#d2ff69", "stroke-width": 2.5, "stroke-linejoin": "round" });
  if (limit <= 30)
    data.forEach((n, i) =>
      add("circle", { cx: posX(i + 1), cy: posY(n), r: 2.6, fill: n < 0 ? "#ffa16b" : "#d2ff69" }),
    );
  const x = posX(order.quantity),
    y = posY(result.estimated);
  add("line", { x1: x, x2: x, y1: top, y2: bottom, stroke: "#ff975c", "stroke-width": 1.5 });
  add("circle", { cx: x, cy: y, r: 10, fill: "#ff8c52", "fill-opacity": 0.22 });
  add("circle", { cx: x, cy: y, r: 5.5, fill: "#ff9159", stroke: "#17221a", "stroke-width": 2 });
}
function chartQuantity(event) {
  const rect = el("chart").getBoundingClientRect();
  const { start, end, limit } = boundaries;
  const x = Math.min(end, Math.max(start, event.clientX - rect.left));
  return 1 + Math.round(((x - start) / (end - start)) * (limit - 1));
}
function drawReceipt() {
  const held = result.status === "held",
    invoiced = Boolean(bill);
  set("receipt-title", row.book);
  set("receipt-state", held ? "On hold" : invoiced ? "Invoiced" : "Quote");
  set("receipt-id", row.event + " / Sample");
  set(
    "product-line",
    result.offerPacks === null ? "Goods" : result.offerPacks + " × " + money(order.offer.unit),
  );
  set(
    "goods",
    money(
      result.offerPacks === null || order.offer.unit === null ? null : result.offerPacks * order.offer.unit,
    ),
  );
  set("freight", money(order.offer.freight));
  set("extras", money(bill?.adjustment));
  set("paid-caption", invoiced ? "Invoice total" : "New quote");
  set("paid", money(bill?.invoiceTotal ?? result.offerTotal));
  set("previous", money(result.baselineTotal));
  const saving = invoiced ? bill.result.verified : result.estimated;
  set(
    "balance-label",
    held ? "Unconfirmed" : (invoiced ? "Invoice" : "Estimated") + (saving < 0 ? " extra cost" : " saving"),
  );
  set("balance", saving === null ? "—" : money(Math.abs(saving)));
  el("balance").parentElement.classList.toggle("loss", saving < 0);
  el("apply").disabled = held;
  el("download").disabled = held;
  el("adjustment").disabled = held;
  set("apply", invoiced ? "Update invoice" : "Apply to invoice");
}
function invalidateBill() {
  const hadBill = Boolean(bill);
  bill = null;
  set(
    "invoice-note",
    hadBill ? "The calculation changed. Apply the adjustment again to update the invoice." : "",
  );
}
function render() {
  invalidateBill();
  order = orderFrom(row, currentControls());
  result = calculateOutcome(order);
  const q = order.quantity;
  if (q) el("range").value = q;
  el("less").disabled = q <= 1;
  el("more").disabled = q >= 100;
  el("quantity").setAttribute("aria-invalid", String(!q));
  for (const k of ["base", "offer"])
    for (const part of ["price", "pack", "freight"]) {
      const key = part === "price" ? "unit" : part;
      const value = (k === "base" ? order.baseline : order.offer)[key];
      el(k + "-" + part).setAttribute("aria-invalid", String(value === null || (part === "pack" && !value)));
    }
  set(
    "checks",
    (row.edition ? "Same edition" : "Different edition") +
      "  ·  " +
      (row.stock ? "In stock" : "Out of stock"),
  );
  el("checks").classList.toggle("hold", !row.stock || !row.edition);
  el("review-link").href = "./replay.html?view=all#" + row.event;
  const held = result.status === "held";
  el("chart-area").hidden = held;
  el("holds").hidden = !held;
  el("probe").hidden = true;
  el("issues").replaceChildren(
    ...result.issues.map((issue) => {
      const li = document.createElement("li");
      li.textContent = issue
        .replace("Baseline", "Current")
        .replace("Quantity must be a positive whole number.", "Choose a quantity from 1 to 100.")
        .replace("pack size must be a positive whole number.", "pack size must be between 1 and 100.");
      return li;
    }),
  );
  const saved = result.estimated;
  const label = held ? "On hold" : saved === 0 ? "Break-even" : saved > 0 ? "Saving" : "Extra cost";
  set("status", label);
  el("status").classList.toggle("warn", held || saved < 0);
  set("difference", held ? "Review needed" : money(Math.abs(saved)));
  el("difference").classList.toggle("warn", held || saved < 0);
  const verdict = held
    ? "The quotes cannot be compared yet."
    : saved === 0
      ? "Both suppliers cost the same for " + copies(q) + "."
      : "The new offer costs " +
        (saved < 0 ? "more" : "less") +
        " for " +
        copies(q) +
        ", including delivery.";
  set("verdict", verdict);
  set("mobile-saving", held ? "Check the quote details" : label + " · " + money(Math.abs(saved)));
  for (const [prefix, quote, count, total] of [
    ["base", order.baseline, result.baselinePacks, result.baselineTotal],
    ["offer", order.offer, result.offerPacks, result.offerTotal],
  ]) {
    set(prefix + "-total", money(total));
    const extra = count * quote.pack - q;
    set(
      prefix + "-count",
      count === null
        ? "Incomplete"
        : count +
            (count === 1 ? " pack" : " packs") +
            (extra ? " · " + extra + " extra" : " · exact quantity"),
    );
  }
  curve = curveFor(order);
  if (!held) {
    const first = curve.findIndex((n) => n > 0) + 1;
    const text = !first
      ? "No saving between 1 and 100 copies."
      : first === 1 && curve.every((n) => n > 0)
        ? "The new offer is cheaper at every quantity shown."
        : "First saving at " +
          copies(first) +
          "." +
          (curve.slice(first).some((n) => n <= 0) ? " Pack sizes can reverse the saving." : "");
    set("insight", text);
    set("chart-selection", copies(q) + " · " + money(saved));
    plot();
  }
  document
    .querySelectorAll("[data-preset]")
    .forEach((button) => button.setAttribute("aria-pressed", String(preset === button.dataset.preset)));
  drawReceipt();
}
function setCount(n) {
  preset = "";
  el("quantity").value = Math.max(1, Math.min(100, n));
  render();
}
function loadOffer(event, quantity = 10, variant = "") {
  row = catalogue.find((r) => r.event === event) ?? catalogue[0];
  el("book-choice").value = row.event;
  const controls = {
    quantity,
    "base-price": row.alternative.toFixed(2),
    "base-pack": 1,
    "base-freight": "0.00",
    "offer-price": variant === "pack" ? "138.00" : row.price.toFixed(2),
    "offer-pack": variant === "pack" ? 6 : 1,
    "offer-freight": variant === "freight" ? "" : "15.00",
  };
  for (const id of fields) el(id).value = controls[id];
  el("adjustment").value = "5.00";
  preset = variant;
  render();
}
async function initialise() {
  const response = await fetch("./assets/pricing-replay.csv");
  if (!response.ok) throw new Error("No catalogue");
  catalogue = parseCatalogue(await response.text());
  el("book-choice").replaceChildren(...catalogue.map((r) => new Option(r.book + " · " + r.event, r.event)));
  el("book-choice").addEventListener("change", (e) => loadOffer(e.target.value, order.quantity || 10));
  for (const id of fields)
    el(id).addEventListener("input", () => {
      preset = "";
      render();
    });
  el("range").addEventListener("input", (e) => setCount(Number(e.target.value)));
  el("less").addEventListener("click", () => setCount(order.quantity - 1));
  el("more").addEventListener("click", () => setCount(order.quantity + 1));
  el("reset").addEventListener("click", () => loadOffer("E001", 10, "standard"));
  for (const button of document.querySelectorAll("[data-preset]"))
    button.addEventListener("click", () => {
      const kind = button.dataset.preset;
      loadOffer(kind === "edition" ? "E002" : "E001", kind === "even" ? 2 : kind === "pack" ? 7 : 10, kind);
    });
  el("adjustment").addEventListener("input", () => {
    invalidateBill();
    drawReceipt();
  });
  el("adjustment").addEventListener("keydown", (event) => {
    if (event.key === "Enter") el("apply").click();
  });
  el("apply").addEventListener("click", () => {
    const next = billFor(order, el("adjustment").value.trim());
    if (!next) {
      set("invoice-note", "Enter a fee or credit with up to two decimals. The invoice must be zero or more.");
      return;
    }
    bill = next;
    drawReceipt();
    const diff = bill.result.verified;
    set(
      "invoice-note",
      "Sample invoice applied. " + money(Math.abs(diff)) + (diff < 0 ? " extra cost." : " saved."),
    );
  });
  el("download").addEventListener("click", () => {
    if (result.status === "held") return;
    const blob = new Blob([comparisonCsv(row, order, bill)], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "sample-comparison-" + row.event + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  el("print").addEventListener("click", () => window.print());
  el("chart").addEventListener("click", (event) => {
    if (curve.length && boundaries) setCount(chartQuantity(event));
  });
  el("chart").addEventListener("pointermove", (event) => {
    if (!curve.length || !boundaries || event.pointerType === "touch") return;
    const n = chartQuantity(event);
    const probe = el("probe");
    probe.hidden = false;
    probe.style.left = Math.max(75, Math.min(boundaries.end - 65, boundaries.posX(n))) + "px";
    probe.style.top = boundaries.posY(curve[n - 1]) + "px";
    probe.textContent = copies(n) + " · " + money(curve[n - 1]);
  });
  el("chart").addEventListener("pointerleave", () => {
    el("probe").hidden = true;
  });
  el("loading").hidden = true;
  el("calculator").hidden = false;
  const params = new URL(window.location.href).searchParams;
  const event = params.get("event") || "E001",
    qty = quantityOf(params.get("qty") ?? "") || 10;
  loadOffer(
    event,
    qty,
    event === "E001" && qty === 10 ? "standard" : event === "E001" && qty === 2 ? "even" : "",
  );
  new ResizeObserver(plot).observe(el("curve"));
}
initialise().catch(() => {
  el("loading").hidden = false;
  set("loading", "The sample catalogue could not load. Reload the page or open the buying desk.");
});
