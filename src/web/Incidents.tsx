import { useState } from "react";
import { ArrowDownRight, CheckCircle2, CircleAlert, Download } from "lucide-react";
import { evidence, incidentReport, type Incident, type Reading } from "../incidents.js";

function duration(ms: number | null) {
  if (ms === null) return "Duration unavailable";
  const seconds = Math.floor(ms / 1000);
  if (!seconds) return "Under 1 second";
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? hours + "h " + (minutes % 60) + "m"
    : Math.floor(hours / 24) + "d " + (hours % 24) + "h";
}

function download(incidents: Incident[], runCount: number) {
  const report = JSON.stringify(incidentReport(incidents, runCount), null, 2);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([report], { type: "application/json" }));
  link.download = "incident-summary.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

type Inspect = (reading: Reading, origin: HTMLButtonElement) => void;
const pageSize = 4;
const filters = ["All", "Open", "Recovered"] as const;

export function Incidents({
  incidents,
  runCount,
  inspect,
}: {
  incidents: Incident[];
  runCount: number;
  inspect: Inspect;
}) {
  const [filter, setFilter] = useState<(typeof filters)[number]>("All");
  const [page, setPage] = useState(0);
  if (!incidents.length) {
    return <p className="quality-meta">No held or failed checks in the loaded history.</p>;
  }
  const open = incidents.filter((i) => !i.recovery).length;
  const counts = { All: incidents.length, Open: open, Recovered: incidents.length - open };
  const shown = incidents.filter(
    (i) => filter === "All" || (filter === "Recovered" ? i.recovery : !i.recovery),
  );
  const pages = Math.ceil(shown.length / pageSize);
  const currentPage = Math.max(0, Math.min(page, pages - 1));
  const start = currentPage * pageSize;
  const end = Math.min(start + pageSize, shown.length);
  return (
    <section className="incidents" aria-labelledby="incident-title">
      <div className="line">
        <h3 className="grow" id="incident-title" tabIndex={-1}>
          Incident history
        </h3>
        <div role="group" className="incident-filters" aria-label="Filter incidents">
          {filters.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => {
                setFilter(f);
                setPage(0);
              }}
            >
              {f} <span>{counts[f]}</span>
            </button>
          ))}
        </div>
      </div>
      <p>
        Based on {runCount} recent {runCount === 1 ? "run" : "runs"}. A confirmed pass closes an incident.
        Duration runs from the first issue to the last issue or recovery.
      </p>
      <ul className="incident-list">
        {shown.slice(start, end).map((i) => (
          <IncidentRow
            key={JSON.stringify([i.first.source.sourceId, i.first.id])}
            incident={i}
            inspect={inspect}
          />
        ))}
      </ul>
      <div className="line incident-footer">
        <span className="quality-meta" role="status">
          {shown.length
            ? "Showing " + (start + 1) + "–" + end + " of " + shown.length
            : "No " + filter.toLowerCase() + " incidents in these runs."}
        </span>
        {pages > 1 && (
          <>
            <button type="button" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>
              Previous page
            </button>
            <button
              type="button"
              disabled={currentPage === pages - 1}
              onClick={() => setPage(currentPage + 1)}
            >
              Next page
            </button>
          </>
        )}
        <div className="incident-export">
          <button
            type="button"
            aria-describedby="incident-export-info"
            onClick={() => download(incidents, runCount)}
          >
            <Download size={16} aria-hidden="true" /> Download all incidents
          </button>
          <span id="incident-export-info" className="quality-meta">
            JSON with source aliases, times, counts and causes
          </span>
        </div>
      </div>
    </section>
  );
}

function IncidentRow({ incident, inspect }: { incident: Incident; inspect: Inspect }) {
  const { first, last, recovery, held, failed, causes, heldRows } = incident;
  const { observedMs, missingOrUnknown } = evidence(incident);
  const source = last.source.sourceLabel || last.source.sourceId;
  const Icon = recovery ? CheckCircle2 : CircleAlert;
  const single = first === last;
  const details = [
    held > 0 && held + (held === 1 ? " held run" : " held runs"),
    failed > 0 && failed + (failed === 1 ? " failed run" : " failed runs"),
    held > 0 && heldRows.toLocaleString() + (heldRows === 1 ? " row held" : " rows held"),
    missingOrUnknown > 0 && missingOrUnknown + " missing or unknown",
  ].filter(Boolean);
  function link(label: string, reading: Reading) {
    const at = new Date(reading.started).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "medium",
    });
    return (
      <button
        type="button"
        onClick={(event) => inspect(reading, event.currentTarget)}
        aria-label={label + " " + at + " for " + source}
      >
        <span>
          {label} <ArrowDownRight size={14} aria-hidden="true" />
        </span>
        <span className="quality-meta">{at}</span>
      </button>
    );
  }
  return (
    <li>
      <div className="incident-info">
        <div className="line">
          <span className={"quality-badge " + (recovery ? "pass" : "failed")}>
            <Icon size={15} aria-hidden="true" />
            {recovery ? "Recovered" : "Open"}
          </span>
          <b>{source}</b>
          <span className="quality-meta">
            {single && !recovery ? "One observation" : duration(observedMs)}
          </span>
        </div>
        <div>{[...causes].join(" · ")}</div>
        <span className="quality-meta">{details.join(" · ")}</span>
      </div>
      <div className="incident-links">
        {link(single ? "Inspect issue" : "First issue", first)}
        {!single && link("Latest issue", last)}
        {recovery && link("Recovery", recovery)}
      </div>
    </li>
  );
}
