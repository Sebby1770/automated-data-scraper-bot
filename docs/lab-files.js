/* global document, Option, TextDecoder */
import { parseSnapshot, MAX_SNAPSHOT_BYTES } from "./snapshot-model.js";

export function filePicker(accept) {
  const find = (id) => document.getElementById(id);
  const popup = find("loader");
  const identity = find("identity");
  const submit = find("apply");
  const error = find("file-error");
  let panels;

  function update() {
    const [before, after] = panels.map((p) => p.data);
    const selected = identity.value;
    const shared = before && after ? before.columns.filter((k) => after.columns.includes(k)) : [];
    const preferred = shared.find((k) => /^(sku|id|code|key|productid|url)$/i.test(k)) ?? shared[0];
    identity.replaceChildren(...shared.map((name) => new Option(name, name)));
    error.textContent = "";
    if (!shared.length) {
      identity.add(new Option(before && after ? "No shared columns" : "Load both files first", ""));
      if (before && after)
        error.textContent = "Use the same column name for the record identifier in both files.";
    } else identity.value = shared.includes(selected) ? selected : preferred;
    identity.disabled = submit.disabled = shared.length === 0;
    find("reverse").disabled = panels.some((p) => p.loading);
  }

  function createPanel([side, name]) {
    const root = find("source-template").content.firstElementChild.cloneNode(true);
    find("pair").append(root);
    const picker = root.querySelector("input");
    const text = root.querySelector("textarea");
    const status = root.querySelector("small");
    root.querySelector("h3").textContent = name;
    picker.id = side + "-file";
    picker.setAttribute("aria-label", name + " file");
    text.id = side + "-text";
    text.setAttribute("aria-label", name + " CSV or JSON");
    status.id = side + "-status";
    status.setAttribute("role", "status");
    text.setAttribute("aria-describedby", status.id);
    const pane = { data: null, name: "", text, loading: false, set };
    let job = 0;
    function show(message, invalid = false) {
      status.textContent = message;
      status.classList.toggle("error", invalid);
      text.setAttribute("aria-invalid", String(invalid));
    }
    function set(value, filename = "", problem = "") {
      job++;
      pane.loading = false;
      pane.name = filename;
      if (value !== text.value) text.value = value;
      pane.data = null;
      if (problem) show(problem, true);
      else if (!value.trim()) show(filename ? "This file is empty." : "Waiting for data", Boolean(filename));
      else {
        try {
          pane.data = parseSnapshot(value);
          show(
            (filename ? filename + " · " : "") +
              pane.data.rows.length +
              " rows · " +
              pane.data.columns.length +
              " fields",
          );
        } catch (e) {
          show(e.message, true);
        }
      }
    }
    async function load(file) {
      if (!file) return;
      const id = ++job;
      pane.data = null;
      pane.loading = true;
      show("Reading file…");
      update();
      if (file.size > MAX_SNAPSHOT_BYTES) set("", "", "Choose a file of 512 KiB or less.");
      else {
        try {
          const bytes = await file.arrayBuffer();
          if (id !== job) return;
          const value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          set(value, file.name);
        } catch {
          if (id !== job) return;
          set("", "", "Choose a readable UTF-8 file.");
        }
      }
      update();
    }
    picker.addEventListener("change", () => {
      void load(picker.files[0]);
      picker.value = "";
    });
    text.addEventListener("input", () => {
      set(text.value);
      update();
    });
    root.addEventListener("dragover", (e) => {
      e.preventDefault();
      root.classList.add("over");
    });
    root.addEventListener("dragleave", () => root.classList.remove("over"));
    root.addEventListener("drop", (e) => {
      e.preventDefault();
      root.classList.remove("over");
      if (e.dataTransfer.files.length !== 1) {
        set("", "", "Drop one file per side.");
        update();
      } else void load(e.dataTransfer.files[0]);
    });
    set("");
    return pane;
  }

  panels = [
    ["before", "Previous"],
    ["after", "Current"],
  ].map(createPanel);
  const reset = () => {
    for (const panel of panels) panel.set("");
    update();
  };
  find("import").addEventListener("click", () => {
    reset();
    popup.showModal();
  });
  for (const id of ["cancel", "dismiss"]) find(id).addEventListener("click", () => popup.close());
  popup.addEventListener("close", reset);
  find("reverse").addEventListener("click", () => {
    const [[a, n], [b, m]] = panels.map((p) => [p.text.value, p.name]);
    panels[0].set(b, m);
    panels[1].set(a, n);
    update();
  });
  find("compare-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (submit.disabled || panels.some((p) => !p.data)) return;
    try {
      const [a, b] = panels;
      accept(a.data, b.data, identity.value, [a.name || "Previous input", b.name || "Current input"]);
      popup.close();
    } catch (e) {
      error.textContent = e.message;
    }
  });
}
