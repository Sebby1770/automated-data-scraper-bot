import { useState } from "react";
import type { DashboardConfig } from "../dashboard.js";
import type { Desk } from "./Workspace.js";
import { request } from "./session.js";

type Preview = {
  config: DashboardConfig;
  canRun: boolean;
  reason?: string;
  summary?: { itemCount: number; alertCount: number; errors: unknown[] };
};
export function Policy({
  desk,
  admin,
  save,
}: {
  desk: Desk;
  admin: boolean;
  save: (action: string, body: unknown) => Promise<void>;
}) {
  const [index, choose] = useState(0),
    [mapping, pick] = useState(0);
  const [reason, explain] = useState("");
  const rule = desk.thresholds[index],
    source = desk.mappings[mapping];
  const [yaml, load] = useState(""),
    [preview, setPreview] = useState<Preview>(),
    [failure, setFailure] = useState(""),
    [pending, setPending] = useState(false);
  async function validate(dryRun: boolean) {
    setFailure("");
    setPending(true);
    try {
      setPreview(await request<Preview>("/api/config/import", { yaml, dryRun }));
    } catch (e) {
      setFailure(String(e));
      setPreview(undefined);
    } finally {
      setPending(false);
    }
  }
  const activate = (id: number) => save("activate", { id, expected: desk.active, reason });
  return (
    <div className="stack">
      <section className="sheet">
        <span className="eyebrow">Current policy</span>
        <h2>{desk.active ? "Revision #" + desk.active : "Approved file"}</h2>
        <p>
          {desk.sources.join(" · ")}
          <br />
          Every {desk.interval} seconds · Enabled destinations {desk.targets.join(", ") || "none"}
        </p>
        <p>
          Each revision changes one setting on the base file. Publishing replaces the previous override. New
          runs use the published revision.
        </p>
        {admin && (
          <label>
            Reason for change
            <input
              value={reason}
              placeholder="What evidence supports this decision?"
              maxLength={300}
              onChange={(e) => explain(e.target.value)}
            />
          </label>
        )}
        {admin && desk.active > 0 && (
          <button disabled={!reason.trim()} onClick={() => activate(0)}>
            Revert to file
          </button>
        )}
        {desk.revisions.map((r) => {
          const change = r.change;
          const replay = r.comparison;
          const label =
            "selector" in change
              ? change.source + " → " + change.selector
              : (desk.thresholds.find(
                  (t) => t.rule === change.rule && t.clause === change.clause && t.index === change.index,
                )?.label ?? "Threshold") +
                " " +
                change.value;
          return (
            <div className="entry" key={r.id}>
              <b>
                #{r.id} · {label}
              </b>
              <span>
                {r.actor} · {change.reason}
                {replay && (
                  <details>
                    <summary>
                      Sample replay · {replay.baseline.reviews} → {replay.candidate.reviews} reviews
                    </summary>
                    <p>
                      {replay.candidate.found} of {replay.candidate.eligible} eligible ·{" "}
                      {replay.gained.length} gained · {replay.lost.length} lost · {replay.retained} retained
                    </p>
                    {replay.candidate.missedIds.map((id) => (
                      <a
                        key={id}
                        href={
                          "https://sebby1770.github.io/automated-data-scraper-bot/replay.html?limit=" +
                          replay.newLimit +
                          "&base=" +
                          replay.oldLimit +
                          "&view=missed#" +
                          id
                        }
                        target="_blank"
                        rel="noreferrer"
                      >
                        Missed {id}{" "}
                      </a>
                    ))}
                    <small> Synthetic catalogue · {replay.fixtureHash.slice(0, 12)}</small>
                  </details>
                )}
              </span>
              {r.id === desk.active ? (
                <strong>Active</strong>
              ) : r.fingerprint !== desk.fingerprint ? (
                <span>Base file changed</span>
              ) : (
                admin && (
                  <button disabled={!reason.trim()} onClick={() => activate(r.id)}>
                    Publish #{r.id}
                  </button>
                )
              )}
            </div>
          );
        })}
      </section>
      {admin && rule && (
        <form
          className="sheet"
          onSubmit={(e) => {
            e.preventDefault();
            const value = Number(new FormData(e.currentTarget).get("limit"));
            void save("revisions", {
              fingerprint: desk.fingerprint,
              rule: rule.rule,
              index: rule.index,
              clause: rule.clause,
              value,
              reason,
            });
          }}
        >
          <h2>Draft a threshold</h2>
          <label>
            Base condition
            <select value={index} onChange={(e) => choose(Number(e.target.value))}>
              {desk.thresholds.map((r, i) => (
                <option key={i} value={i}>
                  {r.label} {r.value}
                </option>
              ))}
            </select>
          </label>
          <label>
            New value
            <input type="number" step="any" name="limit" key={index} defaultValue={rule.value} required />
          </label>
          <button className="solid" disabled={!reason.trim()}>
            Save draft
          </button>
        </form>
      )}
      {admin && source && (
        <form
          className="sheet"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void save("repair", {
              ...source,
              useModel: form.has("model"),
              samples: [1, 2].map((i) => ({
                html: form.get("html" + i),
                expected: Number(form.get("price" + i)),
              })),
            });
          }}
        >
          <h2>Repair a price selector</h2>
          <p>
            Paste two redacted item fragments from the approved source. A candidate must find one price in
            each example and match both expected amounts.
          </p>
          <label>
            Source
            <select value={mapping} onChange={(e) => pick(Number(e.target.value))}>
              {desk.mappings.map((m, i) => (
                <option key={i} value={i}>
                  {m.source} · {m.current}
                </option>
              ))}
            </select>
          </label>
          <div className="pair">
            {[1, 2].map((i) => (
              <div key={i}>
                <label>
                  HTML sample {i}
                  <textarea
                    name={"html" + i}
                    placeholder={'<span class="offer">£24.50</span>'}
                    maxLength={20000}
                    required
                  />
                </label>
                <label>
                  Expected price {i}
                  <input type="number" name={"price" + i} step="any" min="0" required />
                </label>
              </div>
            ))}
          </div>
          <label className="line">
            <input type="checkbox" name="model" /> Rank passing selectors with the local model
          </label>
          <button>Test and save draft</button>
        </form>
      )}
      <section className="sheet">
        <h2>Preview YAML</h2>
        <p>
          Preview a file up to 64 KiB. Simulation fetches approved sources only. It sends no notifications and
          leaves live state unchanged.
        </p>
        <fieldset disabled={pending}>
          <label>
            Configuration file
            <input
              type="file"
              accept=".yaml,.yml"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                load("");
                setPreview(undefined);
                setFailure("");
                if (!file) return;
                if (file.size > 65536) return setFailure("Choose a smaller configuration file.");
                try {
                  load(await file.text());
                } catch {
                  setFailure("Cannot read file.");
                }
              }}
            />
          </label>
          <div className="line">
            <button disabled={!yaml} onClick={() => validate(false)}>
              Validate file
            </button>
            {preview?.canRun && <button onClick={() => validate(true)}>Simulate import</button>}
          </div>
        </fieldset>
        {failure && <p role="alert">{failure}</p>}
        {preview && (
          <div role="status">
            <p>
              {preview.config.sources.length} sources · {preview.config.rules.length} rules ·{" "}
              {preview.reason ?? "Approved for simulation"}
            </p>
            {admin && preview.canRun && preview.config.sources[0]?.type === "html" && (
              <>
                <p>
                  For the public travel book ceiling, copy the price limit into the matching approved rule.
                  The base schedule, source and destinations stay in place.
                </p>
                <button
                  disabled={!reason.trim() || pending}
                  onClick={() => save("revisions", { yaml, reason, fingerprint: desk.fingerprint })}
                >
                  Draft imported price ceiling
                </button>
              </>
            )}
            <details>
              <summary>Inspect configuration</summary>
              <pre>{JSON.stringify(preview.config, null, 2)}</pre>
            </details>
            {preview.summary && (
              <p>
                {preview.summary.itemCount} items · {preview.summary.alertCount} alerts ·{" "}
                {preview.summary.errors.length} errors
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
