import { useMemo, useState, useRef, type Ref } from "react";
import { CheckCircle2, CircleDashed, CircleX, PauseCircle } from "lucide-react";
import { analyzeHistory, checkNames, needsAttention, state, type Reading } from "../incidents.js";
import { Incidents } from "./Incidents.js";
import type { QualityReport } from "../../docs/quality.js";
import type { Desk } from "./Workspace.js";
import "./quality.css";

const outcomes = {
  pass: { text: "Passed", Icon: CheckCircle2 },
  hold: { text: "Held", Icon: PauseCircle },
  pending: { text: "Pending", Icon: CircleDashed },
  failed: { text: "Failed", Icon: CircleX },
  unknown: { text: "Unknown", Icon: CircleDashed },
};
type State = keyof typeof outcomes;
const when = (time: string) =>
  new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
const records = (count: number) => count + (count === 1 ? " record" : " records");

function Badge({ status, text }: { status: State; text?: string }) {
  const { Icon } = outcomes[status];
  return (
    <span className={"quality-badge " + status}>
      <Icon aria-hidden="true" size={15} />
      {text ?? outcomes[status].text}
    </span>
  );
}

export function QualityChecks({ report }: { report: QualityReport }) {
  return (
    <ul className="quality-checks" aria-label="Data quality checks">
      {report.checks.map((check, i) => (
        <li key={i}>
          <Badge status={check.status} />
          <div>
            <b>
              {checkNames[check.code]}
              {check.field ? " · " + check.field : ""}
            </b>
            <p>
              {check.message}
              {check.affected ? (
                <span className="quality-affected">{records(check.affected)} affected</span>
              ) : null}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function statusText(readings: Reading[], index: number) {
  const reading = readings[index];
  return reading.recovered ? "Recovered" : outcomes[state(reading.source)].text;
}

export function QualityPanel({ runs, interval }: Pick<Desk, "runs" | "interval">) {
  const { history, incidents, runCount } = useMemo(() => analyzeHistory(runs), [runs]);
  const [chosen, setChosen] = useState("");
  const [runId, setRunId] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLButtonElement>(null);
  function backToIncidents() {
    const target = origin.current?.isConnected ? origin.current : document.getElementById("incident-title");
    target?.focus();
  }
  function inspect(reading: Reading, link: HTMLButtonElement) {
    origin.current = link;
    setChosen(reading.source.sourceId);
    setRunId(reading.id);
    requestAnimationFrame(() => heading.current?.focus());
  }
  if (!runs.length)
    return (
      <p className="quality-empty">
        Waiting for the first live run. Simulations stay outside this history. Open Watch controls to inspect
        a dry run before enabling delivery.
      </p>
    );
  if (!history.size)
    return <p className="quality-empty">These runs have no source details. See Run history for totals.</p>;

  const sources = [...history.values()];
  const current = sources.filter(([r]) => r.id === runs[0].id);
  const issues = current.filter(([r]) => needsAttention(r.source));
  const selected = history.get(chosen) ?? issues[0] ?? sources[0];
  return (
    <div className="quality-panel">
      <p>
        {current.length
          ? "Latest run · " +
            current.length +
            (current.length === 1 ? " source" : " sources") +
            ", " +
            issues.length +
            " held or failed."
          : "The latest run has no source details."}{" "}
        Select a source and a run to inspect the checks.
      </p>
      <Incidents incidents={incidents} runCount={runCount} inspect={inspect} />
      <div className="quality-layout">
        <div className="quality-sources" role="group" aria-label="Source history">
          {sources.map((readings) => {
            const { source: s, id } = readings[0];
            const stale = !s.lastGoodAt || Date.now() - Date.parse(s.lastGoodAt) > interval * 2000;
            return (
              <button
                key={s.sourceId}
                type="button"
                aria-pressed={selected === readings}
                onClick={() => {
                  setChosen(s.sourceId);
                  setRunId("");
                }}
              >
                <span className="quality-source-head">
                  <b>{s.sourceLabel || s.sourceId}</b>
                  <Badge status={state(s)} text={statusText(readings, 0)} />
                </span>
                <span className="quality-meta">
                  {id !== runs[0].id ? "Earlier run · " : ""}
                  {records(s.itemCount)} · {s.sourceId}
                </span>
                <span className="quality-meta">
                  {s.lastGoodAt ? "Last good " + when(s.lastGoodAt) : "No accepted run recorded"}
                  {stale && s.lastGoodAt ? " · stale" : ""}
                </span>
              </button>
            );
          })}
        </div>
        <Timeline
          readings={selected}
          chosen={runId}
          setChosen={setRunId}
          heading={heading}
          back={incidents.length ? backToIncidents : undefined}
        />
      </div>
    </div>
  );
}

function Timeline({
  readings,
  chosen,
  setChosen,
  heading,
  back,
}: {
  readings: Reading[];
  chosen: string;
  setChosen: (runId: string) => void;
  heading: Ref<HTMLHeadingElement>;
  back?: () => void;
}) {
  // Keep a selected historical run pinned on refresh. Without a selection
  // the detail follows the newest reading of the chosen source.
  const index = Math.max(
    0,
    readings.findIndex((r) => r.id === chosen),
  );
  const current = readings[index];
  const { source } = current;
  const selectedStatus = state(source);
  const baseline = source.quality?.baselineCount;
  const olderIssue = readings.findIndex((r, i) => i > index && needsAttention(r.source));
  const start = Math.floor(index / 10) * 10;
  const bars = readings.slice(start, start + 10);
  const peak = Math.max(...bars.map((r) => r.source.itemCount));
  function choose(position: number) {
    setChosen(position === 0 ? "" : readings[position].id);
  }
  return (
    <div className="quality-detail">
      <div className="line quality-heading">
        <h3 className="grow" ref={heading} tabIndex={-1}>
          {source.sourceLabel || source.sourceId}
        </h3>
        {back && (
          <button type="button" onClick={back}>
            Back to incidents
          </button>
        )}
      </div>
      <div className="quality-tools">
        <select
          aria-label="Inspect a source run"
          value={current.id}
          onChange={(e) => choose(e.target.selectedIndex)}
        >
          {readings.map((r, i) => (
            <option key={r.id} value={r.id}>
              {i === 0 ? "Latest · " : ""}
              {when(r.started)} · {statusText(readings, i)}
            </option>
          ))}
        </select>
        <button type="button" disabled={olderIssue === -1} onClick={() => choose(olderIssue)}>
          Previous issue
        </button>
        <button type="button" disabled={index === 0} onClick={() => choose(0)}>
          Latest
        </button>
      </div>
      <div className="quality-chart" role="group" aria-label="Records observed by run, oldest first">
        {bars
          .map((r, i) => {
            const s = state(r.source);
            const Icon = outcomes[s].Icon;
            const title =
              when(r.started) + " · " + statusText(readings, start + i) + " · " + records(r.source.itemCount);
            return (
              <button
                key={r.id}
                type="button"
                aria-label={title}
                title={title}
                aria-pressed={index === start + i}
                className={s}
                onClick={() => choose(start + i)}
              >
                <span className="quality-plot" aria-hidden="true">
                  <i style={{ height: (100 * r.source.itemCount) / (peak || 1) + "%" }} />
                </span>
                <Icon size={15} aria-hidden="true" />
              </button>
            );
          })
          .reverse()}
      </div>
      <div className="quality-caption">
        <span>Records per run · peak {peak}</span>
        <span>
          {readings.length === 1
            ? "First recorded run"
            : bars.length + " of " + readings.length + " runs · oldest first"}
        </span>
      </div>
      <div className="quality-reading" role="status">
        <Badge status={selectedStatus} text={statusText(readings, index)} />
        <b>{records(source.itemCount)}</b>
        {baseline != null && <span>Last accepted count · {baseline}</span>}
        {baseline != null && baseline !== source.itemCount && (
          <b>
            {Math.abs(source.itemCount - baseline)} {source.itemCount > baseline ? "more" : "fewer"}
          </b>
        )}
      </div>
      <p className="quality-meta">
        {when(current.started)} · Run {current.id}
      </p>
      {selectedStatus === "hold" && (
        <p className="quality-advice">
          This source was excluded from new alerts and price history. Check the source and validate a dry run
          before relying on its data.
        </p>
      )}
      {selectedStatus === "failed" ? (
        <p className="quality-advice">
          The source could not be read. Check service availability and access permissions.
        </p>
      ) : source.quality?.checks?.length ? (
        <QualityChecks report={source.quality} />
      ) : (
        <p className="quality-advice">No individual checks were recorded for this run.</p>
      )}
    </div>
  );
}
