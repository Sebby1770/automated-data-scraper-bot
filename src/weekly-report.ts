import type { PurchaseLine, PurchaseVersion } from "./outcomes.js";

export type Movement = {
  kind: "Recognised" | "Correction" | "Reversal";
  version: PurchaseVersion;
  previous?: PurchaseVersion;
  delta: bigint;
};

export type Week = {
  start: string;
  end: string;
  currency: string;
  net: bigint;
  movements: Movement[];
};

function monday(timestamp: string) {
  const date = new Date(timestamp);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function recognised(p?: PurchaseVersion) {
  return p?.result.status === "verified" && p.result.verified != null ? BigInt(p.result.verified) : null;
}

// A revision belongs to the week in which it was saved. Find the previous
// recognised value before grouping, even if it was saved in an older week.
export function weeklyReport(lines: readonly PurchaseLine[]): Week[] {
  const weeks = new Map<string, Week>();
  for (const line of lines) {
    const versions = [...line.history, line].sort((a, b) => a.revision - b.revision);
    for (const [i, version] of versions.entries()) {
      const previous = versions[i - 1];
      const before = recognised(previous),
        after = recognised(version);
      if (before === null && after === null) continue;
      const start = monday(version.created);
      const currency = version.input.baseline.currency;
      const key = start + "-" + currency;
      let week = weeks.get(key);
      if (!week) {
        const end = new Date(start + "T00:00:00Z");
        end.setUTCDate(end.getUTCDate() + 6);
        week = { start, end: end.toISOString().slice(0, 10), currency, net: 0n, movements: [] };
        weeks.set(key, week);
      }
      const delta = (after ?? 0n) - (before ?? 0n);
      week.net += delta;
      week.movements.push({
        version,
        previous,
        delta,
        kind: after === null ? "Reversal" : before === null ? "Recognised" : "Correction",
      });
    }
  }
  for (const week of weeks.values()) {
    week.movements.sort(
      (a, b) =>
        Date.parse(b.version.created) - Date.parse(a.version.created) ||
        b.version.revision - a.version.revision,
    );
  }
  return [...weeks.values()].sort(
    (a, b) => b.start.localeCompare(a.start) || a.currency.localeCompare(b.currency),
  );
}
