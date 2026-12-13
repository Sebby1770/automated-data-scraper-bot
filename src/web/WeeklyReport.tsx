import { useMemo } from "react";
import { formatMoney } from "../../docs/landed-cost.js";
import type { PurchaseLine, PurchaseVersion } from "../outcomes.js";
import { weeklyReport } from "../weekly-report.js";

const date = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
function change(value: bigint, currency: string) {
  const amount = value < 0n ? -value : value;
  const text =
    amount <= BigInt(Number.MAX_SAFE_INTEGER)
      ? formatMoney(Number(amount), currency)
      : currency +
        " " +
        (amount / 100n).toLocaleString("en-GB") +
        "." +
        String(amount % 100n).padStart(2, "0");
  return (value < 0n ? "−" : value > 0n ? "+" : "") + text;
}
export function WeeklyReport({
  lines,
  openLine,
}: {
  lines: PurchaseLine[];
  openLine: (p: PurchaseVersion) => void;
}) {
  const weeks = useMemo(() => weeklyReport(lines), [lines]);
  const active = lines.filter((p) => p.result.status !== "cancelled");
  const verified = active.filter((p) => p.result.status === "verified").length;
  return (
    <details className="outcome-weeks">
      <summary>Weekly reconciliation</summary>
      <p>
        Net change in verified savings, by save date. Weeks run Monday to Sunday in UTC. Estimates and held
        lines contribute no savings.
      </p>
      <p>
        <b>Current invoice coverage</b> · {verified} of {active.length} non-cancelled order lines verified
        {active.length ? " (" + Math.round((100 * verified) / active.length) + "%)" : ""}.
      </p>
      {!weeks.length && <p>Verified invoices and reversals will appear here.</p>}
      {weeks.map((week) => (
        <details className="outcome-week" key={week.currency + week.start}>
          <summary>
            {date.format(new Date(week.start))} – {date.format(new Date(week.end))} · {week.currency}{" "}
            <b>{change(week.net, week.currency)}</b>
          </summary>
          {week.movements.map(({ version: v, previous, delta, kind }) => (
            <div className="outcome-movement" key={JSON.stringify([v.source, v.order, v.line, v.revision])}>
              <div>
                <b>
                  {kind} · {v.title}
                </b>
                <small>
                  {v.source} · {v.order} / {v.line} · Revision {v.revision}
                </small>
                <small>
                  {v.invoice || previous?.invoice} · {v.actor} ·{" "}
                  {new Date(v.created).toISOString().slice(0, 16).replace("T", " ")} UTC
                </small>
                {previous?.result.status === "verified" && (
                  <small>
                    Verified saving {formatMoney(previous.result.verified, week.currency)} →{" "}
                    {formatMoney(v.result.verified ?? 0, week.currency)}
                  </small>
                )}
              </div>
              <b>{change(delta, week.currency)}</b>
              <button type="button" onClick={() => openLine(v)}>
                View order
              </button>
            </div>
          ))}
        </details>
      ))}
    </details>
  );
}
