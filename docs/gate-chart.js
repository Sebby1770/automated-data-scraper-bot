/* global document */
const svgNS = "http://www.w3.org/2000/svg";
const numbers = new Intl.NumberFormat("en-AU");

export function drawTimeline(canvas, bars, rows, contract, selected) {
  const width = Math.floor(canvas.getBoundingClientRect().width);
  if (width < 10) return;
  const height = Math.floor(canvas.getBoundingClientRect().height);
  const start = 37,
    top = 23,
    bottom = height - 33,
    end = width - 4;
  const step = (end - start) / rows.length;
  const centres = rows.map((_, i) => start + step * (i + 0.5));
  const floors = rows.map((r) => {
    const ref = r.quality.baselineCount;
    return Math.max(
      contract.minItems,
      ref ? Math.floor((ref * (100 - contract.maxDropPercent)) / 100) + 1 : 0,
    );
  });
  const peak = Math.max(4, ...floors, ...rows.map((r) => r.count));
  const interval = Math.ceil(peak / 4);
  const y = (n) => bottom - (n * (bottom - top)) / (interval * 4);
  const barWidth = Math.max(5, Math.min(45, step * 0.56));
  canvas.setAttribute("viewBox", "0 0 " + width + " " + height);
  canvas.replaceChildren();
  function add(tag, params, body, where = canvas) {
    const shape = document.createElementNS(svgNS, tag);
    for (const [name, value] of Object.entries(params)) shape.setAttribute(name, value);
    if (body !== undefined) shape.textContent = body;
    where.append(shape);
    return shape;
  }
  const defs = add("defs", {});
  const hatch = add(
    "pattern",
    { id: "stripe", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(42)" },
    undefined,
    defs,
  );
  add("rect", { width: 6, height: 6, fill: "#fe985c" }, undefined, hatch);
  add("path", { d: "M0 0V6", stroke: "#b74b16", "stroke-width": 3 }, undefined, hatch);
  const gradient = add("linearGradient", { id: "bar", x1: 0, x2: 0, y1: 0, y2: 1 }, undefined, defs);
  add("stop", { offset: 0, "stop-color": "#d0fa7a" }, undefined, gradient);
  add("stop", { offset: 1, "stop-color": "#719c49" }, undefined, gradient);
  for (let i = 0; i <= 4; i++) {
    const point = y(i * interval);
    add("text", { x: 29, y: point + 4, "text-anchor": "end", fill: "#b6c8b8" }, numbers.format(i * interval));
    add("line", {
      x1: start,
      x2: end,
      y1: point,
      y2: point,
      stroke: "#455348",
      "stroke-dasharray": i ? "3 4" : "none",
    });
  }
  rows.forEach((row, i) => {
    const x = centres[i],
      hold = row.quality.status === "hold",
      current = i === selected;
    if (current)
      add("rect", {
        x: x - step * 0.48,
        y: 2,
        width: step * 0.96,
        height: height - 4,
        rx: 5,
        fill: "#eefbe6",
        "fill-opacity": 0.07,
        stroke: "#cfdfcb",
        "stroke-opacity": 0.6,
      });
    const barTop = Math.min(bottom - 3, y(row.count));
    add("rect", {
      x: x - barWidth / 2,
      y: barTop,
      width: barWidth,
      height: bottom - barTop,
      rx: Math.min(5, barWidth * 0.18),
      fill: hold ? "url(#stripe)" : "url(#bar)",
    });
    if (current || step >= 40)
      add(
        "text",
        {
          x,
          y: barTop - 7,
          "text-anchor": "middle",
          fill: current ? "#fff" : "#d8e2d7",
          "font-weight": current ? "800" : "500",
        },
        row.count,
      );
    add(
      "text",
      { x, y: height - 12, "text-anchor": "middle", fill: current ? "white" : "#d1ddcf" },
      step < 23 ? i + 1 : String(i + 1).padStart(2, "0"),
    );
  });
  const line = floors
    .map((v, i) => (i ? "V" + y(v) : "M" + start + " " + y(v)) + " H" + (start + (i + 1) * step))
    .join(" ");
  add("path", { d: line, stroke: "#0b322f", fill: "none", "stroke-width": 3 });
  add("path", { d: line, stroke: "#98e8f3", fill: "none", "stroke-width": 1.7, "stroke-dasharray": "4 3" });
  for (const [i, button] of Array.from(bars.children).entries()) {
    const row = rows[i];
    button.setAttribute("aria-pressed", String(i === selected));
    const label =
      "Run " +
      row.run +
      ", " +
      row.count +
      " rows, " +
      (row.quality.status === "pass" ? "passed" : "held") +
      ", minimum " +
      floors[i];
    button.setAttribute("aria-label", label);
    button.title = label;
  }
}
