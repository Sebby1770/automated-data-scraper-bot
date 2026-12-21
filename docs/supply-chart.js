/* global document, ResizeObserver, setTimeout, clearTimeout */
import { scenario, scaleFor } from "./supply-review.js";
import { formatMoney } from "./landed-cost.js?v=supply";

const svg = (tag, attrs = {}, content = "") => {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) n.setAttribute(name, value);
  n.textContent = content;
  return n;
};
const abbreviated = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function plot(chart, series, quantity, range) {
  const width = Math.floor(chart.getBoundingClientRect().width);
  if (!width) return;
  const height = 183,
    left = 46,
    right = 19,
    top = 20,
    bottom = height - 26;
  const x = (n) => left + ((width - left - right) * (n - 1)) / (range - 1);
  const peak = Math.max(1, ...series.map((p) => p.saving ?? 0));
  const power = 10 ** Math.floor(Math.log10(peak));
  const limit = Math.max(3, (Math.ceil((peak * 2) / power) * power) / 2);
  const y = (v) => bottom - (v / limit) * (bottom - top);
  const defs = svg("defs");
  const gradient = svg("linearGradient", { id: "area-ink", x1: 0, y1: 0, x2: 0, y2: 1 });
  gradient.append(
    svg("stop", { offset: "0%", "stop-color": "#c8ff74", "stop-opacity": 0.44 }),
    svg("stop", { offset: "100%", "stop-color": "#a5fd5a", "stop-opacity": 0.025 }),
  );
  defs.append(gradient);
  chart.setAttribute("viewBox", "0 0 " + width + " " + height);
  chart.replaceChildren(defs);
  const label = (px, py, anchor, value, color = "#bdcabd") =>
    svg("text", { x: px, y: py, "text-anchor": anchor, fill: color }, value);
  for (let i = 0; i <= 3; i++) {
    const v = (limit * i) / 3;
    chart.append(
      svg("line", {
        x1: left,
        x2: width - right,
        y1: y(v),
        y2: y(v),
        stroke: "#4a604d",
        "stroke-dasharray": i ? "3 4" : "none",
      }),
      label(left - 9, y(v) + 4, "end", limit < 300 ? (v / 100).toFixed(2) : abbreviated.format(v / 100)),
    );
  }
  const ticks = [1, range / 5, (2 * range) / 5, (3 * range) / 5, (4 * range) / 5, range];
  for (const q of ticks) {
    if (Math.abs(x(q) - x(quantity)) > 30) chart.append(label(x(q), height - 4, "middle", q));
  }
  // A gap means no eligible comparison at this quantity. A genuine zero
  // appears on the axis with the same styling as any other observed point.
  let segment = [];
  function flush() {
    if (segment.length > 1) {
      const points = segment.map((p) => x(p.quantity) + "," + y(p.saving)).join(" ");
      chart.append(
        svg("polygon", {
          points:
            x(segment[0].quantity) +
            "," +
            bottom +
            " " +
            points +
            " " +
            x(segment.at(-1).quantity) +
            "," +
            bottom,
          fill: "url(#area-ink)",
        }),
        svg("polyline", {
          points,
          fill: "none",
          stroke: "#d2ff69",
          "stroke-width": 2.5,
          "stroke-linejoin": "round",
        }),
      );
    }
    segment = [];
  }
  for (const p of series) {
    if (p.saving == null) flush();
    else segment.push(p);
  }
  flush();
  for (const p of series) {
    if (p.saving != null)
      chart.append(
        svg("circle", { cx: x(p.quantity), cy: y(p.saving), r: 2.6, fill: "#d2ff69", stroke: "#19271a" }),
      );
    else if (p.saving === null)
      chart.append(
        svg("path", {
          d: "M" + (x(p.quantity) - 2) + " " + (bottom - 3) + "l4 4m0 -4l-4 4",
          stroke: "#ffab75",
          "stroke-width": 1.5,
        }),
      );
  }
  const selected = series.find((p) => p.quantity === quantity);
  const cx = x(quantity),
    cy = y(selected.saving ?? 0);
  chart.append(
    svg("line", {
      x1: cx,
      x2: cx,
      y1: top - 8,
      y2: bottom + 1,
      stroke: "#f3ffef",
      "stroke-dasharray": "3 4",
    }),
    label(cx, height - 4, "middle", quantity, "#d2ff69"),
  );
  if (selected.saving != null)
    chart.append(
      svg("circle", { cx, cy, r: 12, fill: "#e5ffa1", "fill-opacity": 0.22 }),
      svg("circle", { cx, cy, r: 6, stroke: "#152411", "stroke-width": 3, fill: "#e3ff9c" }),
    );
}

export function setupChart(select) {
  const chart = document.getElementById("cost-chart");
  const probe = document.getElementById("probe");
  let data,
    previous,
    currency,
    cache = new Map(),
    queue = [],
    timer;
  function read(n) {
    const summary = cache.get(n);
    if (!summary) return undefined;
    return summary.currencies.find((v) => v.currency === currency)?.saving ?? null;
  }
  function draw() {
    if (!previous) return;
    const q = previous.quantity;
    const points = [...new Set([...scaleFor(q), q])].sort((a, b) => a - b);
    plot(
      chart,
      points.map((quantity) => ({ quantity, saving: read(quantity) })),
      q,
      points.at(-1),
    );
  }
  function fill() {
    const started = Date.now();
    while (queue.length && Date.now() - started < 14) {
      const quantity = queue.shift();
      const { summary } = scenario(data, { ...previous, quantity });
      cache.set(quantity, summary);
    }
    draw();
    if (queue.length) timer = setTimeout(fill, 8);
  }
  probe.addEventListener("input", () => select(probe.valueAsNumber));
  new ResizeObserver(draw).observe(chart);
  return (rows, view, unit) => {
    clearTimeout(timer);
    const { rules, summary } = view;
    const points = scaleFor(rules.quantity);
    if (
      data !== rows ||
      previous?.asOf !== rules.asOf ||
      previous.maxAge !== rules.maxAge ||
      +probe.max !== points.at(-1)
    )
      cache.clear();
    data = rows;
    previous = rules;
    currency = unit;
    // Bound the cache during a long drag on a coarse scale.
    for (const q of cache.keys()) if (!points.includes(q)) cache.delete(q);
    cache.set(rules.quantity, summary);
    probe.max = points.at(-1);
    probe.value = rules.quantity;
    const value = read(rules.quantity);
    probe.setAttribute(
      "aria-valuetext",
      rules.quantity +
        " units per product. " +
        (value == null ? "No comparison" : formatMoney(value, unit) + " potential saving"),
    );
    queue = points.filter((q) => !cache.has(q));
    fill();
  };
}
