import { csvRecords } from "./import-readings.js";
import { csvCell } from "./watch-model.js";

const required = ["Event", "Book", "Price", "PriorGBP", "AlternativeGBP", "Currency",
  "InStock", "EditionMatch", "Actionable", "ReviewReason"];

function amount(cell) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(cell)) throw new Error("Invalid GBP amount.");
  const value = Number(cell);
  if (!Number.isSafeInteger(Math.round(value * 100))) throw new Error("Amount exceeds the supported range.");
  return value;
}

function flag(cell) {
  if (cell !== "Yes" && cell !== "No") throw new Error("A label must be Yes or No.");
  return cell === "Yes";
}

export function parseCatalogue(csvText) {
  const records = csvRecords(csvText.replace(/^\uFEFF/, ""));
  const columns = records.next().value?.cells ?? [];
  if (required.some(name => !columns.includes(name)) || new Set(columns).size !== columns.length) {
    throw new Error("Required catalogue columns are missing or duplicated.");
  }
  const ids = new Set();
  const result = [];
  for (const { cells } of records) {
    const row = Object.fromEntries(columns.map((name, i) => [name, cells[i]]));
    if (cells.length !== columns.length || !/^E\d+$/.test(row.Event) || ids.has(row.Event) ||
      !row.Book.trim() || row.Currency !== "GBP") throw new Error("Invalid or duplicate catalogue record.");
    ids.add(row.Event);
    const offer = {
      event: row.Event, book: row.Book, price: amount(row.Price), prior: amount(row.PriorGBP),
      alternative: amount(row.AlternativeGBP), stock: flag(row.InStock), edition: flag(row.EditionMatch),
      eligible: flag(row.Actionable), reason: row.ReviewReason,
    };
    // Keep the reference label independent of either price ceiling.
    const qualifies = offer.stock && offer.edition &&
      Math.round(offer.price * 100) * 10 <= Math.round(offer.alternative * 100) * 9;
    if (qualifies !== offer.eligible || !offer.alternative || !offer.prior) {
      throw new Error("The catalogue evidence conflicts with the label for " + offer.event + ".");
    }
    result.push(offer);
  }
  if (!result.length) throw new Error("The catalogue has no records.");
  return result;
}

export function evaluateCatalogue(records, ceiling, baseline) {
  if (![ceiling, baseline].every(value => Number.isFinite(value) && value >= 0)) {
    throw new Error("Enter valid price ceilings.");
  }
  const rows = records.map(offer => {
    const selected = offer.price <= ceiling;
    const pinned = offer.price <= baseline;
    const status = selected ? (pinned ? "retained" : "gained") : (pinned ? "lost" : "outside");
    return { ...offer, selected, pinned, status };
  });
  const count = predicate => rows.filter(predicate).length;
  const reviewCount = count(row => row.selected);
  const found = count(row => row.selected && row.eligible);
  const eligible = count(row => row.eligible);
  return {
    rows, reviewCount, found, eligible, missed: eligible - found,
    extras: reviewCount - found,
    baselineCount: count(row => row.pinned),
    precision: reviewCount ? found / reviewCount : null,
    recall: eligible ? found / eligible : null,
    gained: count(row => row.status === "gained"),
    lost: count(row => row.status === "lost"),
    retained: count(row => row.status === "retained"),
  };
}

export function decisionCsv(rows, ceiling, baseline, decisions) {
  const data = [
    ["Event", "Book", "Price", "Currency", "PriorGBP", "AlternativeGBP", "InStock", "EditionMatch",
      "Actionable", "ReviewReason", "CeilingGBP", "BaselineGBP", "Selected", "Change", "Disposition",
      "Reviewer", "Note", "SnoozedUntil", "UpdatedAt"],
    ...rows.map(row => {
      const decision = decisions[row.event];
      return [row.event, row.book, row.price, "GBP", row.prior, row.alternative, row.stock ? "Yes" : "No",
        row.edition ? "Yes" : "No", row.eligible ? "Yes" : "No", row.reason, ceiling, baseline,
        row.selected, row.status, decision?.status ?? "Unreviewed", decision?.owner ?? "",
        decision?.note ?? "", decision?.until ?? "", decision?.updated ?? ""];
    }),
  ];
  return data.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function monthlyImpact({ avoided, minutes, hourly, costs, losses }) {
  const hours = avoided * minutes / 60;
  return {
    hours,
    capacity: hours * hourly,
    net: hours * hourly - costs - losses,
    breakEven: minutes && hourly ? Math.ceil((costs + losses) * 60 / (minutes * hourly)) : null,
  };
}
