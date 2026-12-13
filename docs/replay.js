/* global document, window, navigator, Blob, URL, fetch, setTimeout, clearTimeout */
import { parseCatalogue, evaluateCatalogue, decisionCsv, monthlyImpact } from "./replay-model.js";

const el = id => document.getElementById(id);
const pounds = value => "£" + value.toFixed(2);
const percent = value => value === null ? "N/A" : Math.round(100 * value) + "%";
const localKey = id => "scraper-bot.replay.v1." + id;
const statusNames = [...el("disposition").options].map(option => option.value);
const decisions = Object.create(null);
const views = {
  queue: ["To review", row => row.selected],
  missed: ["Missed", row => row.eligible && !row.selected],
  gained: ["Gained", row => row.status === "gained"],
  lost: ["Lost", row => row.status === "lost"],
  retained: ["Retained", row => row.status === "retained"],
  eligible: ["Eligible found", row => row.selected && row.eligible],
  extras: ["Extra reviews", row => row.selected && !row.eligible],
  quiet: ["Quiet", row => !row.selected && !row.eligible],
  all: ["All offers", () => true],
};
const pageSize = 10;
let records;
let result;
let ceiling;
let baseline;
let view;
let filtered;
let page = 0;
let current;
let originalDecision;
let returnFocus;
let snoozeTimer;

function readUrl() {
  const params = new URL(window.location.href).searchParams;
  const price = (key, fallback) => {
    const value = params.get(key);
    return value && /^\d+(?:\.\d{1,2})?$/.test(value) && Number(value) <= 1000000 ? Number(value) : fallback;
  };
  ceiling = price("limit", 25);
  baseline = price("base", 35);
  view = Object.hasOwn(views, params.get("view")) ? params.get("view") : "queue";
}

function replayUrl(id) {
  const url = new URL(window.location.href);
  url.search = "?limit=" + ceiling + "&base=" + baseline + "&view=" + view;
  url.hash = id ?? "";
  return url.href;
}

function readDecision(id) {
  try {
    const data = JSON.parse(window.localStorage.getItem(localKey(id)));
    if (data && statusNames.includes(data.status) && Number.isFinite(Date.parse(data.updated)) &&
      (data.status !== "Snoozed" || Number.isFinite(Date.parse(data.until)))) return data;
  } catch {
    el("storage").textContent = "Review storage is unavailable. Changes last until you reload.";
  }
  return null;
}

function disposition(id) {
  const review = decisions[id];
  if (review?.status === "Snoozed" && Date.parse(review.until) <= Date.now()) return "Unreviewed";
  return review?.status ?? "Unreviewed";
}

function scoredReplay() {
  result = evaluateCatalogue(records, ceiling, baseline);
  el("amount").textContent = "£" + ceiling;
  el("ceiling").max = String(Math.max(65, Math.ceil(ceiling)));
  el("ceiling").step = Number.isInteger(ceiling) ? "1" : "0.01";
  el("ceiling").value = ceiling;
  el("ceiling").setAttribute("aria-valuetext", ceiling + " pounds");
  el("baseline").textContent = "Pinned at £" + baseline;
  el("pin").disabled = ceiling === baseline;
  document.querySelectorAll("[data-price]").forEach(button => {
    button.setAttribute("aria-pressed", String(Number(button.dataset.price) === ceiling));
  });
  el("reviews").textContent = result.reviewCount;
  el("found").textContent = result.found + "/" + result.eligible;
  el("precision").textContent = percent(result.precision);
  el("recall").textContent = percent(result.recall);
  el("eligible-count").textContent = result.found;
  el("extras-count").textContent = result.extras;
  el("missed-count").textContent = result.missed;
  el("quiet-count").textContent = records.length - result.reviewCount - result.missed;
  const cells = result.rows.map(row => {
    const cell = document.createElement("i");
    cell.className = row.selected ? (row.eligible ? "found" : "extra") : (row.eligible ? "missed" : "quiet-cell");
    cell.title = row.event + " · " + row.book + " · " + pounds(row.price);
    return cell;
  });
  el("matrix").replaceChildren(...cells);
  const delta = result.baselineCount - result.reviewCount;
  const change = delta > 0 ? delta + " fewer" : delta < 0 ? -delta + " more" : "The same number of";
  el("outcome").textContent = change + " reviews compared with £" + baseline + ". " +
    (result.missed ? result.missed + " eligible offers missed." : "Every eligible offer is included.");
  renderQueue();
  calculate();
}

function scheduleSnoozes() {
  clearTimeout(snoozeTimer);
  const now = Date.now();
  const expiries = Object.values(decisions).filter(entry => entry?.status === "Snoozed")
    .map(entry => Date.parse(entry.until)).filter(time => time > now);
  if (!expiries.length) return;
  snoozeTimer = setTimeout(() => {
    renderQueue();
    scheduleSnoozes();
  }, Math.min(2147483647, Math.min(...expiries) - now + 1));
}

function renderQueue() {
  const query = el("find").value.trim().toLowerCase();
  const status = el("review-state").value;
  filtered = result.rows.filter(row => views[view][1](row) &&
    (!status || status === disposition(row.event)) &&
    (row.book + " " + row.event).toLowerCase().includes(query));
  document.querySelectorAll("[data-view]").forEach(button => {
    const key = button.dataset.view;
    if (button.closest("#views")) button.querySelector("b").textContent = result.rows.filter(views[key][1]).length;
    if (!button.closest("#empty")) button.setAttribute("aria-pressed", String(view === key));
  });
  const pages = Math.ceil(filtered.length / pageSize);
  page = Math.min(page, Math.max(0, pages - 1));
  const start = page * pageSize;
  el("page").textContent = pages ? "Page " + (page + 1) + " of " + pages : "";
  el("prev").disabled = !page;
  el("next").disabled = page + 1 >= pages;
  el("pages").hidden = pages < 2;
  el("empty").hidden = filtered.length > 0;
  el("export").disabled = !filtered.length;
  el("selection").textContent = views[view][0] + " · " + (filtered.length ?
    (start + 1) + "–" + Math.min(start + pageSize, filtered.length) + " of " + filtered.length : "0 offers");
  el("offers").replaceChildren(...filtered.slice(start, start + pageSize).map(offerRow));
}

function offerRow(row) {
  const tr = document.createElement("tr");
  const title = document.createElement("th");
  title.scope = "row";
  const link = document.createElement("a");
  link.href = replayUrl(row.event);
  link.textContent = row.book;
  link.addEventListener("click", event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    returnFocus = row.event;
    window.history.pushState({ offer: true }, "", link.href);
    inspect(row);
  });
  const small = document.createElement("small");
  small.textContent = row.event + " · " + row.status;
  title.append(link, small);
  tr.append(title);
  tr.insertCell().textContent = pounds(row.price);
  tr.insertCell().textContent = pounds(row.alternative);
  const label = document.createElement("span");
  label.textContent = row.reason;
  label.className = row.eligible ? (row.selected ? "yes" : "risk") : "neutral";
  tr.insertCell().append(label);
  tr.insertCell().textContent = disposition(row.event);
  tr.dataset.event = row.event;
  return tr;
}

function refresh() {
  page = 0;
  window.history.replaceState(null, "", replayUrl());
  scoredReplay();
}

function inspect(row) {
  current = row;
  const data = decisions[row.event];
  originalDecision = data?.updated;
  el("event").textContent = "Synthetic offer · " + row.event;
  el("book").textContent = row.book;
  el("why").textContent = (row.selected ? "Selected" : "Outside the queue") +
    " at £" + ceiling + ". " + (row.pinned ? "Selected" : "Excluded") + " at the pinned £" + baseline + ".";
  el("prior").textContent = pounds(row.prior);
  el("price").textContent = pounds(row.price);
  el("alternative").textContent = pounds(row.alternative);
  const change = (1 - row.price / row.prior) * 100;
  const saving = (1 - row.price / row.alternative) * 100;
  el("saving").textContent = Math.abs(change).toFixed(1) + "% " + (change >= 0 ? "below" : "above") +
    " the previous price. " + pounds(Math.abs(row.alternative - row.price)) + " " +
    (saving >= 0 ? "cheaper" : "more expensive") + " than the alternative.";
  el("criteria").replaceChildren(...[
    row.stock ? "Available now" : "Out of stock",
    row.edition ? "Edition matches" : "Different edition",
    saving.toFixed(1) + "% saving against a 10% minimum",
    row.eligible ? "Eligible under the buying policy" : "Ineligible · " + row.reason,
  ].map(text => {
    const li = document.createElement("li");
    li.textContent = text;
    return li;
  }));
  el("permalink").href = replayUrl(row.event);
  el("compare-quote").href = "./quotes.html?event=" + encodeURIComponent(row.event);
  el("copy-link").textContent = "Copy link";
  el("disposition").value = disposition(row.event);
  el("owner").value = data?.owner ?? "";
  el("note").value = data?.note ?? "";
  el("until").value = data?.until ? localTime(new Date(data.until)) : "";
  el("save-message").textContent = data?.updated ? "Last review · " + new Date(data.updated).toLocaleString() : "";
  updateFields();
  if (!el("case").open) el("case").showModal();
  el("case").scrollTop = 0;
}

function localTime(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function updateFields() {
  const status = el("disposition").value;
  el("assign-label").hidden = status !== "Assigned";
  el("owner").required = status === "Assigned";
  el("snooze-label").hidden = status !== "Snoozed";
  el("until").disabled = status !== "Snoozed";
  el("until").required = status === "Snoozed";
  el("until").min = localTime(new Date(Date.now() + 60000));
  el("note").required = status === "Dismissed";
  el("reason-hint").textContent = status === "Dismissed" ? "(required)" : "(optional)";
}

function closeCase() {
  if (window.history.state?.offer) window.history.back();
  else {
    window.history.replaceState(null, "", replayUrl());
    hideCase();
  }
}

function hideCase() {
  el("case").close();
  const origin = document.querySelector('tr[data-event="' + returnFocus + '"] a');
  if (returnFocus) (origin ?? el("queue-title")).focus({ preventScroll: true });
  returnFocus = null;
  current = null;
}

function saveDecision(event) {
  event.preventDefault();
  const status = el("disposition").value;
  const id = current.event;
  const note = el("note").value.trim();
  const owner = el("owner").value.trim();
  const until = el("until").value;
  if (status === "Dismissed" && !note) return el("save-message").textContent = "Add a reason for dismissing this offer.";
  if (status === "Assigned" && !owner) return el("save-message").textContent = "Enter a reviewer.";
  if (status === "Snoozed" && !(Date.parse(until) > Date.now())) return el("save-message").textContent = "Choose a future time.";
  const review = {
    status, note, owner: status === "Assigned" ? owner : "",
    until: status === "Snoozed" ? new Date(until).toISOString() : "",
    updated: new Date().toISOString(),
  };
  try {
    const last = JSON.parse(window.localStorage.getItem(localKey(id)));
    if (last?.updated !== originalDecision) {
      decisions[id] = readDecision(id);
      el("save-message").textContent = "This offer changed in another tab. Reopen it to see the latest decision.";
      return;
    }
    window.localStorage.setItem(localKey(id), JSON.stringify(review));
  } catch {
    el("storage").textContent = "Review storage is unavailable. Changes last until you reload.";
  }
  decisions[id] = review;
  scheduleSnoozes();
  renderQueue();
  closeCase();
}

function calculate() {
  if (!result) return;
  const inputs = Object.fromEntries([...el("economics").elements].map(input => [input.id, input.valueAsNumber]));
  if (!el("economics").checkValidity()) {
    el("value").textContent = "Enter valid numbers in every field.";
    el("replay-time").textContent = "";
    return;
  }
  const { hours, net, breakEven } = monthlyImpact(inputs);
  const difference = (result.baselineCount - result.reviewCount) * inputs.minutes;
  el("replay-time").textContent = Number(Math.abs(difference).toFixed(1)) + " minutes " +
    (difference >= 0 ? "saved" : "added") + " across this replay compared with the pinned rule.";
  el("value").textContent = Number(hours.toFixed(1)) + " hours · " +
    net.toLocaleString("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "code", maximumFractionDigits: 2 }) +
    " net capacity · " + (breakEven === null ? "No break-even at this rate" : breakEven + " reviews to break even");
}

function bindControls() {
  el("ceiling").oninput = event => { ceiling = Number(event.target.value); refresh(); };
  document.querySelectorAll("[data-price]").forEach(button => {
    button.onclick = () => { ceiling = Number(button.dataset.price); refresh(); };
  });
  el("pin").onclick = () => { baseline = ceiling; refresh(); };
  document.querySelectorAll("[data-view]").forEach(button => {
    button.onclick = () => {
      view = button.dataset.view;
      el("find").value = "";
      el("review-state").value = "";
      refresh();
      if (!button.closest("#views")) el("queue-title").focus();
    };
  });
  for (const id of ["find", "review-state"]) el(id).oninput = () => { page = 0; renderQueue(); };
  for (const [id, step] of [["prev", -1], ["next", 1]]) {
    el(id).onclick = () => { page += step; renderQueue(); el("queue-title").focus(); };
  }
  el("disposition").onchange = updateFields;
  el("decision").onsubmit = saveDecision;
  el("close").onclick = closeCase;
  el("case").oncancel = event => { event.preventDefault(); closeCase(); };
  el("copy-link").onclick = async () => {
    try {
      await navigator.clipboard.writeText(el("permalink").href);
      el("copy-link").textContent = "Link copied";
    } catch {
      el("copy-link").textContent = "Copy the offer link manually";
      el("permalink").focus();
    }
  };
  window.addEventListener("popstate", () => {
    readUrl();
    scoredReplay();
    const row = result.rows.find(entry => "#" + entry.event === window.location.hash);
    if (row) inspect(row);
    else if (current) hideCase();
  });
  window.addEventListener("storage", event => {
    if (event.key && !event.key.startsWith("scraper-bot.replay.v1.")) return;
    for (const { event: id } of records) decisions[id] = readDecision(id);
    scheduleSnoozes();
    renderQueue();
  });
  window.addEventListener("focus", renderQueue);
  el("economics").onsubmit = event => event.preventDefault();
  el("economics").oninput = calculate;
  el("use-replay").onclick = () => { el("avoided").value = result.baselineCount - result.reviewCount; calculate(); };
  el("export").onclick = () => {
    const csv = decisionCsv(filtered, ceiling, baseline, decisions);
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.href = url;
    link.download = "buying-desk-" + view + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
}

const drill = [
  ["Break extraction", "100 valid observations. Source revision A is healthy."],
  ["Restore revision A", "Revision B returned 0 of 100 records. Batch held. Last good records preserved. No price alerts created."],
  ["Simulate partial delivery", "Replayed revision A in isolation. All 100 records validated. The owner resumes this watch."],
  ["Retry failed destination", "E001 · Destination A accepted attempt 1. Destination B returned 503. Only B is pending."],
  ["Complete", "E001 · B accepted attempt 2. A received one call. Two destinations confirmed."],
];
let step = 0;
function drillStep() {
  el("trace").replaceChildren(...drill.slice(0, step + 1).map(([, description]) => {
    const item = document.createElement("li");
    item.textContent = description;
    return item;
  }));
  el("step").textContent = drill[step][0];
  el("step").disabled = step === drill.length - 1;
}

async function start() {
  el("step").onclick = () => { step += 1; drillStep(); };
  el("restart").onclick = () => { step = 0; drillStep(); };
  drillStep();
  try {
    const response = await fetch("./assets/pricing-replay.csv");
    if (!response.ok) throw new Error("Catalogue unavailable");
    records = parseCatalogue(await response.text());
    if (records.length !== 100) throw new Error("Incomplete catalogue");
  } catch {
    el("loading").textContent = "The catalogue could not be verified. Reload to retry or download the source CSV.";
    el("impact").hidden = true;
    return;
  }
  for (const { event: id } of records) decisions[id] = readDecision(id);
  readUrl();
  bindControls();
  scheduleSnoozes();
  scoredReplay();
  for (const id of ["simulation", "stage-bottom", "queue"]) el(id).hidden = false;
  el("loading").hidden = true;
  const row = result.rows.find(entry => "#" + entry.event === window.location.hash);
  if (row) inspect(row);
}
start();
