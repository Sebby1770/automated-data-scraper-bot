import { useEffect, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Check,
  Download,
  Inbox,
  LogOut,
  Radio,
  ReceiptText,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import type { DeliveryReceipt, SourceHealth } from "../types.js";
import type { PolicyChange } from "../review-store.js";
import { App } from "./App.js";
import { request, setCredential } from "./session.js";
import { Outcomes } from "./Outcomes.js";
import { Policy } from "./Policy.js";

type User = { name: string; workspace: string; role: string };
type Profiles = { activePath: string; profiles: { path: string; label: string }[] };
type Case = {
  conditions?: import("../types.js").Alert["conditions"];
  policyHash?: string;
  id: string;
  item: string;
  title: string;
  source: string;
  rule: string;
  observed: string;
  run: string;
  revision: number;
  fingerprint: string;
  values: Record<string, unknown>;
  prior?: number;
  reason?: string;
  suppressed?: boolean;
  alertId: string;
  version: number;
  review: { status: string; note: string; owner: string; until?: string };
};
export type Desk = {
  active: number;
  paused: boolean;
  targets: string[];
  sources: string[];
  attempts: DeliveryReceipt[];
  skips: { startedAt: string; reason: string }[];
  cases: Case[];
  deliveries: DeliveryReceipt[];
  interval: number;
  runs: {
    id: string;
    started: string;
    finished: string;
    alerts: number;
    items: number;
    errors: number;
    health?: SourceHealth[];
  }[];
  thresholds: { rule: number; clause: string; index: number; label: string; value: number }[];
  mappings: { source: string; current: string }[];
  fingerprint: string;
  revisions: {
    id: number;
    actor: string;
    created: string;
    change: PolicyChange;
    fingerprint: string;
    comparison?: {
      baseline: { reviews: number };
      candidate: { reviews: number; found: number; eligible: number; missedIds: string[] };
      oldLimit: number;
      newLimit: number;
      gained: string[];
      lost: string[];
      retained: number;
      fixtureHash: string;
    };
  }[];
  events: { actor: string; action: string; detail: string; created: string }[];
};
type Save = (action: string, body: unknown) => Promise<void>;
const tabs = [
  ["Reviews", Inbox],
  ["Outcomes", ReceiptText],
  ["Operations", Activity],
  ["Policies", SlidersHorizontal],
  ["Watch controls", Radio],
] as const;
const when = (time?: string) =>
  time ? new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Never";
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
const initial = new URLSearchParams(location.search);
const demoHref = "https://sebby1770.github.io/automated-data-scraper-bot/replay.html";

export function Workspace() {
  const [session, setSession] = useState<(User & Profiles) | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  async function login(token: string) {
    setLoading(true);
    setMessage("");
    setCredential(token);
    try {
      const user = await request<User>("/api/session");
      const profiles = await request<Profiles>("/api/config/profiles");
      setSession({ ...user, ...profiles });
    } catch (e) {
      setCredential("");
      setMessage(err(e) === "Unauthorized" ? "Enter a valid dashboard token." : err(e));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    try {
      localStorage.removeItem("dashboardSecret");
      localStorage.removeItem("scraperRunHistory");
    } catch {
      /* Private browser */
    }
    void login("");
  }, []);
  if (!session)
    return (
      <main className="desk login">
        <form
          className="sheet"
          onSubmit={(e) => {
            e.preventDefault();
            void login(String(new FormData(e.currentTarget).get("token") ?? ""));
          }}
        >
          <span className="eyebrow">
            <Radio size={18} /> Watch desk
          </span>
          <h1>Open workspace</h1>
          <p>Use the token issued by your administrator. It stays in memory until you sign out or reload.</p>
          <label>
            Dashboard token
            <input name="token" type="password" autoComplete="current-password" required />
          </label>
          <button className="solid" disabled={loading}>
            {loading ? "Connecting…" : "Sign in"}
          </button>
          {message && <p role="status">{message}</p>}
          <a href={demoHref}>
            Explore the public demo <ArrowUpRight size={14} />
          </a>
        </form>
      </main>
    );
  return (
    <Shell
      user={session}
      logout={() => {
        setCredential("");
        setSession(null);
        setMessage("");
        history.replaceState(null, "", location.pathname);
      }}
    />
  );
}
function Shell({ user, logout }: { user: User & Profiles; logout: () => void }) {
  const [profile, setProfile] = useState(
    user.profiles.find((p) => p.path === initial.get("profile"))?.path ?? user.activePath,
  );
  const [section, setSection] = useState<string>(initial.get("tab") === "outcomes" ? "Outcomes" : "Reviews");
  const [demo, setDemo] = useState(initial.get("mode") === "demo");
  const [id, select] = useState(location.hash.slice(1));
  const [refresh, bump] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [desk, setDesk] = useState<Desk>();
  const query = "?profile=" + encodeURIComponent(profile) + (demo ? "&mode=demo" : "");
  const path = "/api/review";
  const admin = user.role === "admin",
    edit = user.role !== "viewer";
  useEffect(() => {
    history.replaceState(
      null,
      "",
      location.pathname +
        query +
        (section === "Outcomes"
          ? "&tab=outcomes"
          : section === "Reviews" && id
            ? "#" + encodeURIComponent(id)
            : ""),
    );
  }, [query, id, section]);
  useEffect(() => {
    let active = true;
    setError("");
    if (section !== "Watch controls")
      void request<Desk>(path + query)
        .then((value) => {
          if (active) setDesk(value);
        })
        .catch((e) => {
          if (active) setError(err(e));
        });
    return () => {
      active = false;
    };
  }, [query, refresh, section]);
  function changeSection(tab: string, sample = false, caseId = "") {
    setSection(tab);
    setDesk(undefined);
    setDemo(sample);
    select(caseId);
    setNotice("");
    setError("");
    bump((x) => x + 1);
  }
  const save: Save = async (action, body) => {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await request<{ count?: number; selector?: string; id?: number } | undefined>(
        path + "/" + action + query,
        body,
      );
      if (action === "demo") changeSection("Reviews", true);
      else {
        setNotice(
          result?.selector
            ? "Draft #" + result.id + " verified with " + result.selector
            : result?.id
              ? "Saved draft #" + result.id
              : action === "retry"
                ? "Processed " + result?.count + " receipts."
                : "Saved to workspace.",
        );
        bump((x) => x + 1);
      }
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  };
  async function download() {
    try {
      const data = await request<Desk>(path + query + "&export=1");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      a.download = (demo ? "sample-" : "") + "review-history.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      setError(err(e));
    }
  }
  return (
    <>
      <header className="desk deskbar">
        <div className="wrap line">
          <strong>
            <Radio /> Watch desk
          </strong>
          <select
            aria-label="Active profile"
            disabled={busy}
            value={profile}
            onChange={(e) => {
              setProfile(e.target.value);
              changeSection(section);
            }}
          >
            {user.profiles.map((p) => (
              <option key={p.path} value={p.path}>
                {p.label}
              </option>
            ))}
          </select>
          <span className="user">
            {user.workspace} / {user.name} · {user.role}
          </span>
          <button disabled={busy} onClick={logout}>
            <LogOut size={15} /> Sign out
          </button>
        </div>
        <nav className="wrap line">
          {tabs.map(([tab, Icon]) => (
            <button
              key={tab}
              disabled={busy}
              aria-current={section === tab ? "page" : undefined}
              onClick={() => changeSection(tab, demo && (tab === "Reviews" || tab === "Outcomes"))}
            >
              <Icon size={16} />
              {tab}
            </button>
          ))}
        </nav>
      </header>
      {section === "Watch controls" ? (
        <App key={profile} profile={profile} role={user.role} />
      ) : (
        <main className="desk wrap page">
          <div className="line">
            <div className="grow">
              <span className="eyebrow">{demo ? "Synthetic catalogue · isolated queue" : profile}</span>
              <h1>{section === "Reviews" ? "Review inbox" : section}</h1>
            </div>
            {(section === "Reviews" || section === "Outcomes") && (
              <button disabled={busy} onClick={() => changeSection(section, !demo)}>
                {demo ? "Return to live" : section === "Outcomes" ? "Sample outcomes" : "Sample inbox"}
              </button>
            )}
            <button disabled={busy} onClick={() => bump((x) => x + 1)}>
              <RefreshCw size={15} />
              Refresh
            </button>
            {desk && section !== "Outcomes" && (
              <button onClick={download}>
                <Download size={15} />
                Export JSON
              </button>
            )}
          </div>
          {error && (
            <p className="problem" role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="notice">
              {notice}
            </p>
          )}
          {!desk && !error && <p>Loading workspace…</p>}
          {desk && (
            <fieldset disabled={busy}>
              {desk.paused && <p className="problem">Live delivery is paused for this profile.</p>}
              {section === "Reviews" && (
                <Reviews
                  key={query}
                  {...{ desk, id, select, edit, demo, save }}
                  onPurchase={(caseId) => changeSection("Outcomes", demo, caseId)}
                />
              )}
              {section === "Outcomes" && (
                <Outcomes
                  key={query}
                  {...{ query, edit, demo, refresh, setBusy }}
                  cases={desk.cases}
                  fromCase={id}
                  onReview={(caseId) => changeSection("Reviews", demo, caseId)}
                />
              )}
              {section === "Operations" && <Operations {...{ desk, admin, edit, save }} />}
              {section === "Policies" && <Policy key={profile} {...{ desk, admin, save }} />}
            </fieldset>
          )}
        </main>
      )}
    </>
  );
}
function Reviews({
  desk,
  id,
  select,
  edit,
  demo,
  save,
  onPurchase,
}: {
  onPurchase: (caseId: string) => void;
  desk: Desk;
  id: string;
  select: (id: string) => void;
  edit: boolean;
  demo: boolean;
  save: Save;
}) {
  const [search, setSearch] = useState(""),
    [status, setStatus] = useState(demo || id ? "All" : "open"),
    [sort, setSort] = useState(demo ? "Recent" : "Largest drop");
  const [expanded, expand] = useState(Boolean(id));
  const stale =
    desk.runs[0]?.health?.filter(
      (s) =>
        s.status !== "healthy" ||
        !s.lastGoodAt ||
        Date.now() - Date.parse(s.lastGoodAt) > desk.interval * 2000,
    ) ?? [];
  const statuses = desk.cases.map((c) => c.review.status);
  const rows = desk.cases.filter(
    (c) =>
      (status === "All" || status === c.review.status) &&
      [c.title, c.source, c.rule, c.id, c.review.owner]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const drop = (c: Case) =>
    c.prior !== undefined && typeof c.values.price === "number" && c.prior > 0
      ? 1 - c.values.price / c.prior
      : -Infinity;
  if (sort === "Largest drop") rows.sort((a, b) => drop(b) - drop(a));
  if (sort === "Oldest") rows.reverse();
  const current = rows.find((c) => c.id === id) ?? rows[0];
  if (!desk.cases.length)
    return (
      <section className="sheet welcome">
        <Inbox size={42} />
        <h2>{demo ? "Load the sample inbox" : "No live cases yet"}</h2>
        <p>
          Review 15 synthetic offers, assign a buyer and record a decision. These examples stay separate from
          live cases and never trigger notifications.
        </p>
        <div className="line">
          {edit && (
            <button className="solid" onClick={() => save("demo", {})}>
              Load 15 sample cases
            </button>
          )}
          <a href={demoHref}>
            Compare pricing rules <ArrowUpRight size={15} />
          </a>
        </div>
      </section>
    );
  return (
    <>
      {stale.length > 0 && (
        <p className="problem">
          Check Operations for stale or incomplete sources · {stale.map((s) => s.sourceLabel).join(", ")}
        </p>
      )}
      <div className="line summary-strip">
        {["open", "assigned", "snoozed", "useful", "dismissed"].map((s) => (
          <button key={s} aria-pressed={s === status} onClick={() => setStatus(status === s ? "All" : s)}>
            <strong>{statuses.filter((v) => v === s).length}</strong> {s}
          </button>
        ))}
        <span>Latest observation {when(desk.cases[0]?.observed)}</span>
      </div>
      <div className="line filters">
        <input
          aria-label="Search inbox"
          placeholder="Search title, source or owner"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select aria-label="Review status" value={status} onChange={(e) => setStatus(e.target.value)}>
          {["All", "open", "assigned", "snoozed", "useful", "dismissed"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select aria-label="Order cases" value={sort} onChange={(e) => setSort(e.target.value)}>
          {["Recent", "Largest drop", "Oldest"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <span>
          {rows.length} of {desk.cases.length} cases
        </span>
      </div>
      {current ? (
        <div className={expanded ? "boards expanded" : "boards"}>
          <div className="caseList">
            {rows.map((c) => (
              <button
                aria-pressed={current.id === c.id}
                key={c.id}
                onClick={() => {
                  select(c.id);
                  expand(true);
                  if (matchMedia("(max-width:760px)").matches)
                    requestAnimationFrame(() => document.getElementById("backToCases")?.focus());
                }}
              >
                <span>
                  {c.source} · {c.review.status}
                </span>
                <b>{c.title}</b>
                <span>
                  {c.review.owner || "Unassigned"} · {when(c.observed)}
                </span>
              </button>
            ))}
          </div>
          <div className="caseBody">
            <button
              className="backToCases"
              id="backToCases"
              onClick={() => {
                expand(false);
                requestAnimationFrame(() =>
                  document.querySelector<HTMLButtonElement>(".caseList [aria-pressed=true]")?.focus(),
                );
              }}
            >
              ← Back to cases
            </button>
            <Detail
              key={current.id + ":" + current.version}
              c={current}
              {...{ edit, save, demo, onPurchase }}
              receipts={desk.deliveries.filter(
                (d) => d.runId === current.run && d.alertIds.includes(current.alertId),
              )}
            />
          </div>
        </div>
      ) : (
        <p>No cases match these filters.</p>
      )}
    </>
  );
}
function Detail({
  onPurchase,
  c,
  edit,
  save,
  demo,
  receipts,
}: {
  onPurchase: (caseId: string) => void;
  c: Case;
  edit: boolean;
  save: Save;
  demo: boolean;
  receipts: DeliveryReceipt[];
}) {
  const [note, setNote] = useState(c.review.note),
    [owner, setOwner] = useState(c.review.owner);
  const record = (status: string) =>
    save("case", {
      id: c.id,
      version: c.version,
      status,
      note,
      owner,
      until: status === "snoozed" ? new Date(Date.now() + 86400000).toISOString() : undefined,
    });
  return (
    <article id="detail" className="sheet">
      <span className="eyebrow">
        {c.source} / {c.review.status}
      </span>
      <h2>{c.title}</h2>
      <p>
        {c.rule} · {when(c.observed)}
      </p>
      <div className="facts">
        {Object.entries({ ...c.values, ...(c.prior !== undefined ? { prior: c.prior } : {}) }).map(
          ([k, v]) => (
            <div key={k}>
              <small>{k}</small>
              <b>{String(v)}</b>
            </div>
          ),
        )}
      </div>
      {demo && <p>Reference label · {c.reason}</p>}
      <details>
        <summary>Evidence and receipts</summary>
        <p>
          Run {c.run} · {c.revision ? "revision #" + c.revision : "base file"}
          <br />
          Item {c.item}
          <br />
          Fingerprint {c.fingerprint}
          {c.policyHash && (
            <>
              <br />
              Policy {c.policyHash}
            </>
          )}
        </p>
        {c.conditions?.map((check, i) => (
          <p key={i}>
            {check.group} · {check.field} {check.operator} {check.threshold ?? ""} ·{" "}
            {check.matched ? "matched" : "unmatched"}
          </p>
        ))}
        {receipts.length ? (
          receipts.map((r) => (
            <p key={r.destination}>
              {r.destination} · {r.status} · {r.attempts} attempts
            </p>
          ))
        ) : (
          <p>{c.suppressed ? "Notifications suppressed" : "No linked delivery in recent history."}</p>
        )}
      </details>
      {c.review.until && c.review.status === "snoozed" && <p>Snoozed until {when(c.review.until)}</p>}
      <label>
        Owner
        <input disabled={!edit} maxLength={80} value={owner} onChange={(e) => setOwner(e.target.value)} />
      </label>
      <label>
        Review note
        <textarea
          disabled={!edit}
          value={note}
          placeholder="Record the buying decision or reason for dismissal"
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {edit && (
        <div className="line">
          <button className="solid" onClick={() => record("useful")}>
            <Check size={15} />
            Useful
          </button>
          <button disabled={!note.trim()} onClick={() => record("dismissed")}>
            Dismiss
          </button>
          <button disabled={!owner.trim()} onClick={() => record("assigned")}>
            Assign
          </button>
          <button onClick={() => record("snoozed")}>Snooze 24h</button>
          <button onClick={() => record("open")}>Reopen</button>
          <button onClick={() => onPurchase(c.id)}>
            <ReceiptText size={15} />
            Record purchase
          </button>
        </div>
      )}
    </article>
  );
}
function Operations({ desk, admin, edit, save }: { desk: Desk; admin: boolean; edit: boolean; save: Save }) {
  const feedback = new Map<string, { useful: number; dismissed: number; unresolved: number }>();
  for (const item of desk.cases) {
    const counts = feedback.get(item.source) ?? { useful: 0, dismissed: 0, unresolved: 0 };
    const status = item.review.status;
    counts[status === "useful" || status === "dismissed" ? status : "unresolved"]++;
    feedback.set(item.source, counts);
  }
  const latest = desk.runs[0],
    failed = desk.deliveries.filter((r) => r.status === "failed");
  return (
    <div className="stack">
      <section className="sheet">
        <div className="line">
          <h2 className="grow">Source health</h2>
          {admin && (
            <button onClick={() => save("pause", { paused: !desk.paused })}>
              {desk.paused ? "Resume live delivery" : "Pause live delivery"}
            </button>
          )}
        </div>
        {!latest && <p>Waiting for the first live run. Simulations stay outside this history.</p>}
        {latest?.health?.map((s) => (
          <div className="entry" key={s.sourceId}>
            <b>{s.sourceLabel}</b>
            <span>
              {s.status} · {s.itemCount} items
              {!s.lastGoodAt || Date.now() - Date.parse(s.lastGoodAt) > desk.interval * 2000
                ? " · stale"
                : ""}
            </span>
            <span>Last good {when(s.lastGoodAt)}</span>
          </div>
        ))}
      </section>
      <section className="sheet">
        <div className="line">
          <h2 className="grow">Delivery receipts</h2>
          {edit && (
            <button disabled={!failed.length || desk.paused} onClick={() => save("retry", {})}>
              Retry failed deliveries
            </button>
          )}
        </div>
        <p>
          Acceptance confirms the provider took the request. Check its records before resolving any unknown
          outcome.
        </p>
        {desk.deliveries.map((r) => (
          <div className="entry" key={r.messageId + r.destination}>
            <b>{r.destination}</b>
            <span>
              {r.status} · {r.attempts} attempts
            </span>
            <span>{when(r.updatedAt)}</span>
            {admin && r.status === "unknown" && (
              <details>
                <summary>Resolve manually</summary>
                <p>{r.messageId}</p>
                {["accepted", "failed"].map((outcome) => (
                  <button
                    key={outcome}
                    onClick={() =>
                      save("reconcile", { messageId: r.messageId, destination: r.destination, outcome })
                    }
                  >
                    Confirm {outcome}
                  </button>
                ))}
              </details>
            )}
          </div>
        ))}
      </section>
      <section className="sheet">
        <h2>Run history</h2>
        {latest && (
          <p>
            Expected next run{" "}
            {when(new Date(Date.parse(latest.started) + desk.interval * 1000).toISOString())} at a{" "}
            {desk.interval}s cadence. Manual runs may differ.
          </p>
        )}
        <details>
          <summary>Skipped triggers ({desk.skips.length})</summary>
          {desk.skips.map((s, i) => (
            <p key={i}>
              {when(s.startedAt)} · {s.reason}
            </p>
          ))}
        </details>
        <details>
          <summary>Delivery attempts ({desk.attempts.length})</summary>
          {desk.attempts.map((a, i) => (
            <p key={i}>
              {when(a.updatedAt)} · {a.destination} · attempt {a.attempts} · {a.status} · {a.messageId}
            </p>
          ))}
        </details>
        {desk.runs.map((r) => (
          <div className="entry" key={r.id}>
            <b>{when(r.started)}</b>
            <span>
              {r.items} items · {r.alerts} alerts · {r.errors} errors
            </span>
            <small>{r.id}</small>
          </div>
        ))}
      </section>
      <section className="sheet">
        <h2>Feedback by source</h2>
        <p>
          Reviews describe flagged cases. Measure missed opportunities separately with a labelled holdout.
        </p>
        {[...feedback]
          .sort((a, b) => b[1].dismissed - a[1].dismissed)
          .map(([source, counts]) => (
            <div className="entry" key={source}>
              <b>{source}</b>
              <span>
                {counts.useful} useful · {counts.dismissed} dismissed
              </span>
              <span>{counts.unresolved} unresolved</span>
            </div>
          ))}
      </section>
      <section className="sheet">
        <h2>Recent activity</h2>
        {desk.events.map((e, i) => (
          <div className="entry" key={i}>
            <b>
              {e.actor} · {e.action}
            </b>
            <span>{e.detail}</span>
            <span>{when(e.created)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
