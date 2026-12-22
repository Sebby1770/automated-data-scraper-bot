/* global document, Option, URL, Blob, setTimeout */
import { formatMoney } from "./landed-cost.js";
import { orderBuckets, draftLines, draftFiles } from "./supply-draft.js";

const get = (suffix) => document.getElementById("order-" + suffix);
const set = (suffix, text) => {
  get(suffix).textContent = text;
};
const count = (n) => n + (n === 1 ? " line" : " lines");

function previewLine(line, currency) {
  const item = document.createElement("li");
  const detail = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = line.sku;
  const title = document.createElement("span");
  title.textContent = line.title;
  detail.append(name, title);
  const cost = document.createElement("div");
  const amount = document.createElement("strong");
  amount.textContent = formatMoney(line.planned, currency);
  const packs = document.createElement("span");
  packs.textContent = line.packs + (line.packs === 1 ? " pack × " : " packs × ") + line.pack;
  cost.append(amount, packs);
  item.append(detail, cost);
  return item;
}

export function setupOrder({
  groupLines = orderBuckets,
  getLines = draftLines,
  prepareFiles = draftFiles,
  describe,
} = {}) {
  const modal = get("dialog");
  // Only fixed interface content lives in this template. User values are
  // inserted as text nodes, including product titles and supplier names.
  modal.innerHTML = `
    <div class="order-heading">
      <h2 id="order-title">Order draft<span class="period">.</span></h2>
      <button type="button" id="order-close">Close</button>
    </div>
    <p id="order-guide"></p>
    <label>Supplier and currency
      <select id="order-supplier"></select>
    </label>
    <div id="order-body">
      <div class="order-totals">
        <div>Current<strong id="order-baseline"></strong></div>
        <div>Delivered<strong id="order-planned"></strong></div>
        <div>Est. saving<strong id="order-saving"></strong></div>
      </div>
      <h3 id="order-count"></h3>
      <ul id="order-lines" aria-labelledby="order-count" tabindex="0"></ul>
      <div class="order-fields">
        <label>Source<input type="text" id="order-source" required autocomplete="off" spellcheck="false"></label>
        <label>Order number<input type="text" id="order-number" required autocomplete="off" spellcheck="false"></label>
      </div>
      <p>Use a separate order number for each supplier and currency. Each SKU becomes a line ID at revision 1. Invoice and case details stay blank.</p>
      <label id="order-parts" hidden>File to download<select id="order-part"></select></label>
    </div>
    <p id="order-status" role="status"></p>
    <button type="button" class="button" id="order-download" disabled>Download estimate CSV ↓</button>
  `;
  let buckets = [],
    files = [],
    lines = [],
    quantity,
    sample;

  function reset() {
    buckets = [];
    files = [];
    lines = [];
    for (const id of ["source", "number"]) get(id).value = "";
    for (const id of [
      "supplier",
      "part",
      "guide",
      "status",
      "count",
      "lines",
      "baseline",
      "planned",
      "saving",
    ])
      get(id).replaceChildren();
    get("download").disabled = get("parts").hidden = get("body").hidden = true;
  }

  function showIssue(message) {
    get("download").disabled = true;
    get("status").classList.add("order-problem");
    set("status", message);
  }

  function prepare() {
    files = [];
    get("download").disabled = get("parts").hidden = true;
    get("part").replaceChildren();
    get("status").classList.remove("order-problem");
    const source = get("source").value,
      order = get("number").value;
    if (!source.trim() || !order.trim()) {
      set("status", "Enter a source and order number to prepare the download.");
      return;
    }
    try {
      files = prepareFiles(lines, source, order);
      if (files.length > 1) {
        get("parts").hidden = false;
        get("part").replaceChildren(
          ...files.map(
            (file, i) =>
              new Option("Part " + (i + 1) + " of " + files.length + " · " + count(file.count), String(i)),
          ),
        );
      }
      set(
        "status",
        files.length > 1
          ? "Download each part and preview it separately in Outcomes. Each file fits the 500-line, 96 KiB import limit."
          : "Ready for preview in the private workspace under Outcomes → Import CSV.",
      );
      get("download").disabled = false;
    } catch (error) {
      showIssue(error.message);
    }
  }

  function preview() {
    const bucket = buckets[get("supplier").selectedIndex];
    files = [];
    lines = [];
    get("body").hidden = true;
    get("source").value = get("number").value = "";
    get("lines").replaceChildren();
    try {
      lines = getLines(bucket, quantity, sample);
      for (const field of ["baseline", "planned", "saving"]) {
        const total = lines.reduce((sum, line) => sum + line[field], 0);
        set(field, formatMoney(total, bucket.currency));
      }
      set(
        "count",
        describe
          ? describe(lines)
          : count(lines.length) +
              " · " +
              quantity +
              (quantity === 1 ? " unit requested per line" : " units requested per line"),
      );
      get("lines").replaceChildren(...lines.map((line) => previewLine(line, bucket.currency)));
      get("lines").scrollTop = 0;
      get("body").hidden = false;
      prepare();
    } catch (error) {
      showIssue(error.message);
    }
  }

  get("supplier").addEventListener("change", preview);
  for (const id of ["source", "number"]) get(id).addEventListener("input", prepare);
  get("download").addEventListener("click", () => {
    const index = get("part").selectedIndex < 0 ? 0 : get("part").selectedIndex;
    const file = files[index];
    if (!file) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([file.csv], { type: "text/csv;charset=utf-8" }));
    const part = files.length > 1 ? "-part-" + (index + 1) + "-of-" + files.length : "";
    link.download = (sample ? "sample-" : "") + "order-estimates" + part + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  get("close").addEventListener("click", () => {
    modal.close();
    reset();
  });
  modal.addEventListener("cancel", reset);
  modal.addEventListener("close", () => {
    if (!modal.open) reset();
  });

  return function open(groups, units, isSample) {
    reset();
    quantity = units;
    sample = isSample;
    set(
      "guide",
      (sample ? "Sample data. Use a sample workspace. " : "") +
        "This local export creates an estimate. No order is placed.",
    );
    try {
      buckets = groupLines(groups, units, isSample);
      if (!buckets.length) throw new Error("Select at least one eligible switch.");
      get("supplier").replaceChildren(
        ...buckets.map(
          (bucket, i) =>
            new Option(
              bucket.supplier + " · " + bucket.currency + " · " + count(bucket.groups.length),
              String(i),
            ),
        ),
      );
      preview();
    } catch (error) {
      showIssue(error.message);
    }
    modal.showModal();
    modal.scrollTop = 0;
  };
}
