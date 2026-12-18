/* global document, Option, TextDecoder */
import { parseSnapshot, MAX_SNAPSHOT_BYTES } from "./snapshot-model.js";
import { mapSnapshots, validField, contractFor, initialLimits } from "./gate-model.js";

const el = (id) => document.getElementById(id);

export function setupFiles(accept, stop) {
  const modal = el("files");
  let files = [],
    ticket = 0;
  function clear() {
    ticket++;
    files = [];
    for (const id of ["order", "id-field", "metric", "file-status", "error"]) el(id).replaceChildren();
    el("source-id").value = "catalogue";
    el("mapping").hidden = true;
    el("apply").disabled = true;
    el("picker").value = "";
  }
  el("upload").addEventListener("click", () => {
    stop();
    clear();
    modal.showModal();
  });
  for (const id of ["close", "cancel"]) el(id).addEventListener("click", () => modal.close());
  modal.addEventListener("close", clear);
  const columns = () => files[0].snapshot.columns.filter(validField);
  function metric(preferred) {
    const possible = columns().filter((c) => c !== el("id-field").value);
    el("metric").replaceChildren(
      new Option("Skip range check", ""),
      ...possible.map((c) => new Option(c, c)),
    );
    el("metric").value = possible.includes(preferred)
      ? preferred
      : possible.find((c) => /^(price|close|amount|stock|cost|value)$/i.test(c)) || "";
  }
  el("id-field").addEventListener("change", () => metric(el("metric").value));
  function showOrder() {
    const names = columns();
    const current = el("id-field").value,
      value = el("metric").value;
    el("id-field").replaceChildren(...names.map((c) => new Option(c, c)));
    el("id-field").value = names.includes(current)
      ? current
      : names.find((c) => /^(id|sku|code|title|name|key)$/i.test(c)) || names[0] || "";
    metric(value);
    el("apply").disabled = !names.length;
    el("error").textContent = names.length
      ? ""
      : "The first file needs a usable identifier column. Move another export first or rename a column.";
    el("order").replaceChildren(
      ...files.map(({ name, snapshot }, i) => {
        const li = document.createElement("li");
        const text = document.createElement("span");
        text.textContent = i + 1 + ". " + name + " · " + snapshot.rows.length + " rows";
        li.append(text);
        for (const move of [-1, 1]) {
          const b = document.createElement("button"),
            dest = i + move;
          b.textContent = move === 1 ? "↓" : "↑";
          b.disabled = dest < 0 || dest >= files.length;
          b.setAttribute("aria-label", "Move file " + (i + 1) + (move === 1 ? " later" : " earlier"));
          b.addEventListener("click", () => {
            [files[dest], files[i]] = [files[i], files[dest]];
            showOrder();
            const buttons = el("order").children[dest].querySelectorAll("button");
            const primary = buttons[move === 1 ? 1 : 0];
            (primary.disabled ? buttons[move === 1 ? 0 : 1] : primary).focus();
            el("file-status").textContent = "Moved " + name + " to run " + (dest + 1) + ".";
          });
          li.append(b);
        }
        return li;
      }),
    );
  }
  el("picker").addEventListener("change", async () => {
    const selection = Array.from(el("picker").files);
    clear();
    const job = ticket;
    if (selection.length < 2 || selection.length > 12) {
      el("error").textContent = "Select 2 to 12 files together.";
      return;
    }
    const staged = [];
    el("file-status").textContent = "Checking files locally…";
    selection.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
    for (const file of selection) {
      try {
        if (file.size > MAX_SNAPSHOT_BYTES) throw new Error("Choose a file of 512 KiB or less.");
        const data = await file.arrayBuffer();
        if (job !== ticket) return;
        const snapshot = parseSnapshot(new TextDecoder("utf-8", { fatal: true }).decode(data));
        staged.push({ name: file.name, snapshot });
      } catch (e) {
        if (job !== ticket) return;
        el("file-status").textContent = "";
        el("error").textContent = file.name + " · " + e.message;
        return;
      }
    }
    files = staged;
    el("mapping").hidden = false;
    el("file-status").textContent = "Sorted by filename. Adjust the order if needed.";
    showOrder();
  });
  el("apply").addEventListener("click", () => {
    const mapping = {
      source: el("source-id").value.trim(),
      key: el("id-field").value,
      metric: el("metric").value,
    };
    try {
      contractFor(mapping, initialLimits);
      const series = mapSnapshots(files, mapping);
      modal.close();
      accept(series, mapping);
      el("results").focus();
    } catch (e) {
      el("error").textContent = e.message;
    }
  });
}
