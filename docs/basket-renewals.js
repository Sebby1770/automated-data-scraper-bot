import { validateBasketSettings } from "./basket-model.js?v=stress";

const DAY = 86400000;
function midnight(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith("0000")) return NaN;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
}

// Each active reference supports the comparison, even when the supplier
// cannot accept a new order. A retained quote needs just one renewal.
export function renewals(result, settings) {
  const { asOf, maxAge } = validateBasketSettings(settings);
  const today = midnight(asOf);
  const dates = new Map();
  for (const item of result.items) {
    if (item.status === "excluded" || item.status === "held") continue;
    for (const line of [item.current, item.chosen]) {
      if (!line || line.issues.length || dates.has(line.row)) continue;
      const observed = midnight(line.observed);
      const age = observed + maxAge * DAY;
      const expiry = midnight(line.expires);
      const end = Math.min(age, expiry);
      if (!(observed <= today && today <= end)) continue;
      dates.set(line.row, {
        supplier: line.supplier,
        sku: line.sku,
        title: line.title || item.title || line.sku,
        row: line.row,
        role: line.role,
        lastDay: new Date(end).toISOString().slice(0, 10),
        reason: age === expiry ? "both" : age < expiry ? "age" : "expiry",
      });
    }
  }
  return [...dates.values()].sort((a, b) =>
    a.lastDay === b.lastDay ? a.row - b.row : a.lastDay < b.lastDay ? -1 : 1,
  );
}

// Calendar field values are plain TEXT. Drop control characters from the
// input before adding our own escaped newlines between individual quotes.
function label(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Check the quote names for the calendar.");
  return value.replace(/[\p{Cc}\p{Cs}\u2028\u2029]+/gu, " ").replace(/[\\;,]/g, "\\$&");
}

// iCalendar folds after at most 75 UTF-8 octets. The continuation space
// counts toward that limit and a multi-byte character must remain intact.
function fold(line) {
  let output = "",
    width = 0;
  for (const character of line) {
    const n = character.codePointAt(0);
    const bytes = n <= 0x7f ? 1 : n <= 0x7ff ? 2 : n <= 0xffff ? 3 : 4;
    if (width + bytes > 75) {
      output += "\r\n ";
      width = 1;
    }
    output += character;
    width += bytes;
  }
  return output;
}

// A stable, non-secret identifier keeps repeated exports of the same set
// on the same day independent of download time or source file order.
function groupId(labels) {
  let id = 14695981039346656037n;
  for (const ch of [...labels].sort().join("\n"))
    id = BigInt.asUintN(64, (id ^ BigInt(ch.codePointAt(0))) * 1099511628211n);
  return id.toString(16);
}

export function renewalCalendar(entries, timestamp = new Date()) {
  if (!Array.isArray(entries) || !entries.length) throw new Error("No quote renewals to export.");
  if (
    !(timestamp instanceof Date) ||
    !Number.isFinite(timestamp.getTime()) ||
    timestamp.getUTCFullYear() < 1 ||
    timestamp.getUTCFullYear() > 9999
  )
    throw new Error("Use a valid calendar timestamp.");
  const stamp = timestamp.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const groups = new Map();
  for (const entry of entries) {
    if (!Number.isFinite(midnight(entry?.lastDay))) throw new Error("Check the quote renewal date.");
    const { lastDay, title, sku, supplier } = entry;
    if (!groups.has(lastDay)) groups.set(lastDay, []);
    groups.get(lastDay).push(label(title) + " (" + label(sku) + ") · " + label(supplier));
  }
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Scraper Bot//Basket Planner//EN"];
  for (const date of [...groups.keys()].sort()) {
    const labels = groups.get(date);
    const day = date.replaceAll("-", "");
    lines.push(
      "BEGIN:VEVENT",
      "UID:renewal-" + day + "-" + groupId(labels) + "@basket.scraperbot.invalid",
      "DTSTAMP:" + stamp,
      "DTSTART;VALUE=DATE:" + day,
      "DURATION:P1D",
      "TRANSP:TRANSPARENT",
      "SUMMARY:Review " + labels.length + (labels.length === 1 ? " quote" : " quotes"),
      "DESCRIPTION:Last valid day for these quotes.\\n" + labels.join("\\n"),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
