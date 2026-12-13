import { useEffect, useState, useRef, type FormEvent } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  Download,
  FileUp,
  Plus,
  ReceiptText,
  ShieldCheck,
  X,
} from "lucide-react";
import { formatMoney } from "../../docs/landed-cost.js";
import type { OutcomeReport, PurchaseLine, PurchaseVersion } from "../outcomes.js";
import type { Desk } from "./Workspace.js";
import { request } from "./session.js";
import { WeeklyReport } from "./WeeklyReport.js";
import "./outcomes.css";

type Case = Desk["cases"][number];
type Props = {
  query: string;
  edit: boolean;
  demo: boolean;
  refresh: number;
  setBusy: (busy: boolean) => void;
  cases: Case[];
  fromCase: string;
  onReview: (id: string) => void;
};
const columns = [
  "Source",
  "Order",
  "Line",
  "Revision",
  "CaseID",
  "Title",
  "Product",
  "Quantity",
  "Currency",
  "BaselineUnit",
  "BaselinePack",
  "BaselineFreight",
  "OfferUnit",
  "OfferPack",
  "OfferFreight",
  "Invoice",
  "InvoiceTotal",
  "Cancelled",
  "OfferProduct",
  "OfferCurrency",
  "BaselineAvailable",
  "OfferAvailable",
];
type Cell = string | number;
function csv(rows: Cell[][], safe = false) {
  return (
    rows
      .map((row) =>
        row
          .map((value) => {
            let v = String(value);
            if (safe && typeof value === "string" && /^[\s\uFEFF]*[=+@-]/.test(v)) v = "'" + v;
            return '"' + v.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n") + "\r\n"
  );
}
const keyOf = (p: PurchaseVersion) => JSON.stringify([p.source, p.order, p.line]);
const price = (minor?: number | null) =>
  minor == null ? "" : Math.trunc(minor / 100) + "." + String(minor % 100).padStart(2, "0");
const flag = (v: boolean) => (v ? "Yes" : "No");
const label = {
  estimated: "Estimated",
  verified: "Verified",
  cancelled: "Cancelled",
  held: "Needs evidence",
};
const when = (date: string) =>
  new Date(date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
function purchaseRow(p: PurchaseVersion): Cell[] {
  const { input, source, order, line, revision, caseId, title, invoice } = p;
  const a = input.baseline,
    b = input.offer;
  return [
    source,
    order,
    line,
    revision,
    caseId,
    title,
    a.product,
    input.quantity,
    a.currency,
    price(a.unit),
    a.pack ?? 1,
    price(a.freight),
    price(b.unit),
    b.pack ?? 1,
    price(b.freight),
    invoice,
    price(input.invoiceTotal),
    flag(!!input.cancelled),
    b.product,
    b.currency,
    flag(a.available),
    flag(b.available),
  ];
}
function reportCsv(report: OutcomeReport) {
  const extra = [
    "Status",
    "BaselineTotal",
    "OfferTotal",
    "PendingSaving",
    "VerifiedSaving",
    "Issues",
    "Actor",
    "RecordedAt",
  ];
  const numeric = (n?: number | null) => (n == null ? "" : n / 100);
  return csv(
    [
      [...columns, ...extra],
      ...report.lines.map((p) => {
        const r = p.result;
        return [
          ...purchaseRow(p),
          r.status,
          numeric(r.baselineTotal),
          numeric(r.offerTotal),
          numeric(r.status === "estimated" ? r.estimated : null),
          numeric(r.status === "verified" ? r.verified : null),
          r.issues.join(" / "),
          p.actor,
          p.created,
        ];
      }),
    ],
    true,
  );
}
function download(filename: string, text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function examples(cases: Case[]) {
  const find = (id: string) => (cases.some((c) => c.id === id) ? id : "");
  return csv([
    columns,
    [
      "Sample",
      "PO-100",
      "1",
      1,
      find("E001"),
      "Field Notes",
      "BOOK-01",
      10,
      "GBP",
      "32.00",
      1,
      0,
      "24.50",
      1,
      15,
      "INV-01",
      "265.00",
      "No",
      "BOOK-01",
      "GBP",
      "Yes",
      "Yes",
    ],
    [
      "Sample",
      "PO-101",
      "1",
      1,
      find("E003"),
      "Paper Harbour",
      "BOOK-03",
      4,
      "GBP",
      29,
      1,
      0,
      25,
      1,
      8,
      "",
      "",
      "No",
      "BOOK-03",
      "GBP",
      "Yes",
      "Yes",
    ],
    [
      "Sample",
      "PO-102",
      "1",
      1,
      find("E002"),
      "City Atlas",
      "BOOK-02",
      2,
      "GBP",
      28,
      1,
      0,
      "18.75",
      1,
      5,
      "",
      "",
      "No",
      "BOOK-02-OLD",
      "GBP",
      "Yes",
      "Yes",
    ],
  ]);
}
type Mode = "idle" | "new" | "file" | "invoice" | "cancel";
export function Outcomes({ query, edit, demo, refresh, setBusy, cases, fromCase, onReview }: Props) {
  const endpoint = "/api/review/outcomes";
  const [report, setReport] = useState<OutcomeReport>();
  const [selected, choose] = useState("");
  const [mode, setMode] = useState<Mode>(fromCase && edit ? "new" : "idle");
  const [preview, setPreview] = useState<{ csv: string; data: OutcomeReport }>();
  const [error, fail] = useState(""),
    [message, notify] = useState("");
  const [filter, filterBy] = useState("all"),
    [search, setSearch] = useState("");
  const [draft, setDraft] = useState<PurchaseLine>();
  const previewRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    fail("");
    setPreview(undefined);
    notify("");
    void request<OutcomeReport>(endpoint + query)
      .then((data) => {
        if (current) setReport(data);
      })
      .catch((e) => {
        if (current) fail(String(e.message));
      });
    return () => {
      current = false;
    };
  }, [query, refresh]);
  useEffect(() => {
    if (preview) previewRef.current?.focus();
  }, [preview]);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  function open(next: Mode, line?: PurchaseLine) {
    setDraft(line);
    setMode(next);
    setPreview(undefined);
    notify("");
    fail("");
    if (next !== "idle") requestAnimationFrame(() => editorRef.current?.focus());
  }
  async function review(text: string, hash?: string) {
    setBusy(true);
    fail("");
    notify("");
    try {
      const data = await request<OutcomeReport>(endpoint + "/import" + query, {
        csv: text,
        commit: !!hash,
        previewHash: hash,
      });
      if (!hash) {
        setPreview({ csv: text, data });
        return;
      }
      const changed = preview?.data.staged?.[0];
      setReport(data);
      open("idle");
      filterBy("all");
      setSearch("");
      if (changed) choose(keyOf(changed));
      notify((demo ? "Sample" : "Live") + " ledger updated. " + summary(data));
    } catch (e) {
      fail(e instanceof Error ? e.message : "Import failed. Check the file and try again.");
    } finally {
      setBusy(false);
    }
  }
  async function loadFile(file?: File) {
    if (!file) return;
    setPreview(undefined);
    fail("");
    if (file.size > 96 * 1024) return fail("Choose a file up to 96 KiB.");
    setBusy(true);
    try {
      await review(await file.text());
    } catch {
      fail("Cannot read that file. Choose a UTF-8 CSV.");
    } finally {
      setBusy(false);
    }
  }
  async function exportReport() {
    setBusy(true);
    fail("");
    try {
      const data = await request<OutcomeReport>(endpoint + query + "&export=1");
      download((demo ? "sample-" : "") + "purchase-outcomes.csv", reportCsv(data));
    } catch (e) {
      fail(e instanceof Error ? e.message : "Export failed.");
    } finally {
      setBusy(false);
    }
  }
  const lines = report?.lines ?? [];
  const rows = lines.filter(
    (p) =>
      (filter === "all" || p.result.status === filter) &&
      [p.title, p.order, p.invoice, p.source, p.input.baseline.product]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const current = rows.find((p) => keyOf(p) === selected) ?? rows[0];
  const changes = preview?.data.staged ?? [];
  const applyCount = changes.length;
  const sample = demo && edit && lines.length === 0;
  return (
    <div className="outcomes">
      <div className="line outcome-toolbar">
        <span className="grow">
          {demo
            ? "Sample orders stay in the isolated demo ledger."
            : "Private purchase records for this profile."}
        </span>
        {edit && (
          <>
            <button onClick={() => open("file")}>
              <FileUp size={16} />
              Import CSV
            </button>
            <button className="solid" onClick={() => open("new")}>
              <Plus size={16} />
              Add order line
            </button>
          </>
        )}
        {!!lines.length && (
          <button onClick={exportReport}>
            <Download size={16} />
            Export all CSV
          </button>
        )}
      </div>
      {message && (
        <p role="status" className="notice">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" tabIndex={-1} ref={errorRef} className="problem">
          {error}
        </p>
      )}
      {!report && !error && <p>Loading purchase records…</p>}
      {report && mode !== "idle" && edit && (
        <div className="sheet outcome-editor" ref={editorRef} tabIndex={-1} hidden={!!preview}>
          <div className="line">
            <h2 className="grow">
              {
                {
                  new: "New order line",
                  file: "Import order lines",
                  cancel: "Reverse this purchase",
                  invoice: draft && missingCosts(draft).length ? "Complete quote costs" : "Reconcile invoice",
                }[mode]
              }
            </h2>
            <button aria-label="Close editor" onClick={() => open("idle")}>
              <X size={16} />
            </button>
          </div>
          {mode === "file" ? (
            <>
              <p>
                Choose a UTF-8 CSV, up to 500 rows and 96 KiB. Prices are decimal amounts per pack. Enter 0
                for free freight. Blank costs need evidence.
              </p>
              <button onClick={() => download("purchase-template.csv", csv([columns]))}>
                Download CSV template
              </button>
              <label>
                Purchase CSV
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    void loadFile(file);
                  }}
                />
              </label>
              <small>
                New lines start at revision 1. Each correction increments the revision by one. Source, order
                and line identify the purchase. Use Yes or No for flags. Omitting availability columns
                confirms both products are available. Blank offer codes and currencies match the baseline.
              </small>
            </>
          ) : mode === "new" ? (
            <OrderForm cases={cases} fromCase={fromCase} demo={demo} review={review} />
          ) : (
            draft && (
              <Correction key={keyOf(draft) + mode} line={draft} cancel={mode === "cancel"} review={review} />
            )
          )}
        </div>
      )}
      {preview && (
        <div className="sheet outcome-preview" tabIndex={-1} ref={previewRef}>
          <span className="eyebrow">Preview only · {demo ? "Sample ledger" : "Live ledger"}</span>
          <h2>Check the changes</h2>
          <p>{summary(preview.data)} Nothing has been saved.</p>
          <div className="outcome-changes">
            {changes.map((p) => (
              <div key={keyOf(p) + "/" + p.revision} className="outcome-change">
                <div>
                  <b>{p.title}</b>
                  <small>
                    {p.source} · {p.order} / {p.line} · Revision {p.revision}
                  </small>
                </div>
                <span>{label[p.result.status]}</span>
                <b>{saving(p)}</b>
                {p.result.issues.length > 0 && <small>{p.result.issues.join(" ")}</small>}
                <details>
                  <summary>Review figures</summary>
                  <Figures p={p} />
                </details>
              </div>
            ))}
          </div>
          <div className="line">
            {!!applyCount && (
              <button className="solid" onClick={() => review(preview.csv, preview.data.previewHash)}>
                Apply {applyCount} {applyCount === 1 ? "change" : "changes"}
              </button>
            )}
            <button onClick={() => setPreview(undefined)}>
              {mode === "idle" ? "Discard preview" : "Back to edit"}
            </button>
            {error && <button onClick={() => review(preview.csv)}>Check again</button>}
          </div>
        </div>
      )}
      {report && !lines.length && mode === "idle" && !preview && (
        <section className="sheet outcome-empty">
          <ReceiptText size={32} />
          <h2>{demo ? "Try a purchase reconciliation" : "No purchases recorded"}</h2>
          <p>
            {demo
              ? "Compare a quote with its invoice, review one pending order and see why an edition mismatch is held."
              : "Record an order against a review case or import your supplier file. Estimates move to verified savings once the invoice arrives."}
          </p>
          {sample && (
            <button className="solid" onClick={() => review(examples(cases))}>
              Preview 3 sample orders
            </button>
          )}
          {!edit && <p>An operator can add order lines to this ledger.</p>}
        </section>
      )}
      {!!lines.length && report && (
        <>
          <section className="outcome-totals" aria-label="Current savings by currency">
            {report.totals.map((t) => (
              <div className="outcome-total" key={t.currency}>
                <div>
                  <small>{t.currency} · Verified savings</small>
                  <b>{t.verifiedCount ? formatMoney(t.verified, t.currency) : "—"}</b>
                  <span>{t.verifiedCount} invoiced</span>
                </div>
                <div>
                  <small>Pending estimate</small>
                  <b>{t.estimatedCount ? formatMoney(t.estimated, t.currency) : "—"}</b>
                  <span>{t.estimatedCount} waiting for invoices</span>
                </div>
                <div>
                  <small>Needs evidence</small>
                  <b>{t.heldCount}</b>
                  <span>{t.cancelledCount} cancelled</span>
                </div>
              </div>
            ))}
          </section>
          {!preview && (
            <WeeklyReport
              lines={lines}
              openLine={(p) => {
                choose(keyOf(p));
                filterBy("all");
                setSearch("");
                requestAnimationFrame(() => document.getElementById("outcome-detail")?.focus());
              }}
            />
          )}
          <div className="line filters">
            <input
              aria-label="Search purchases"
              placeholder="Find a title, order or invoice"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select aria-label="Purchase status" value={filter} onChange={(e) => filterBy(e.target.value)}>
              <option value="all">All statuses</option>
              {Object.entries(label).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
            <span>
              {rows.length} of {lines.length} lines
            </span>
          </div>
          {current ? (
            <div className="outcome-grid">
              <div className="outcome-list" aria-label="Purchase lines">
                {rows.map((p) => (
                  <button
                    key={keyOf(p)}
                    aria-pressed={current === p}
                    onClick={() => {
                      choose(keyOf(p));
                      if (matchMedia("(max-width:760px)").matches)
                        document.getElementById("outcome-detail")?.focus();
                    }}
                  >
                    <span className="outcome-name">
                      <small>
                        {p.source} · {p.order} / {p.line}
                      </small>
                      <b>{p.title}</b>
                    </span>
                    <ChevronRight size={17} />
                    <span className={"outcome-tag " + p.result.status}>{label[p.result.status]}</span>
                    <b>{saving(p)}</b>
                  </button>
                ))}
              </div>
              <article className="sheet outcome-detail" id="outcome-detail" tabIndex={-1}>
                <span className="eyebrow">
                  {current.source} / {current.order} / {current.line}
                </span>
                <h2>{current.title}</h2>
                <div className="line">
                  <span className={"outcome-tag " + current.result.status}>
                    {label[current.result.status]}
                  </span>
                  {current.caseId && cases.some((c) => c.id === current.caseId) && (
                    <button onClick={() => onReview(current.caseId)}>
                      Open case {current.caseId.slice(0, 12)} <ArrowUpRight size={14} />
                    </button>
                  )}
                </div>
                <Figures p={current} />
                {edit && !preview && mode === "idle" && current.result.status !== "cancelled" && (
                  <div className="line">
                    <button className="solid" onClick={() => open("invoice", current)}>
                      <ShieldCheck size={15} />
                      {missingCosts(current).length
                        ? "Complete costs"
                        : current.invoice
                          ? "Correct invoice"
                          : "Reconcile invoice"}
                    </button>
                    <button onClick={() => open("cancel", current)}>Cancel line</button>
                  </div>
                )}
                <details>
                  <summary>Revision history ({current.history.length + 1})</summary>
                  {[current, ...current.history].map((v) => (
                    <div className="outcome-history" key={v.revision}>
                      <b>
                        Revision {v.revision} · {label[v.result.status]} · {saving(v)}
                      </b>
                      <small>
                        {v.actor} · {when(v.created)}
                      </small>
                      {v.invoice && (
                        <small>
                          Invoice {v.invoice} ·{" "}
                          {formatMoney(v.input.invoiceTotal ?? null, v.input.offer.currency)}
                        </small>
                      )}
                    </div>
                  ))}
                </details>
              </article>
            </div>
          ) : (
            <p>No order lines match these filters.</p>
          )}
        </>
      )}
    </div>
  );
}

function summary(report: OutcomeReport) {
  const c = report.changes;
  return c ? c.inserted + " new · " + c.updated + " revised · " + c.unchanged + " unchanged." : "";
}
function saving(p: PurchaseVersion) {
  const r = p.result;
  return formatMoney(
    r.status === "estimated" ? r.estimated : r.status === "verified" ? r.verified : null,
    r.currency,
  );
}
function Figures({ p }: { p: PurchaseVersion }) {
  const { input, result } = p;
  const a = input.baseline,
    b = input.offer;
  const rows = [
    ["Product code", a.product, b.product],
    ["Available", flag(a.available), flag(b.available)],
    ["Price per pack", formatMoney(a.unit, a.currency), formatMoney(b.unit, b.currency)],
    [
      "Packs × units",
      [result.baselinePacks ?? "—", a.pack].join(" × "),
      [result.offerPacks ?? "—", b.pack].join(" × "),
    ],
    ["Freight", formatMoney(a.freight, a.currency), formatMoney(b.freight, b.currency)],
    ["Delivered", formatMoney(result.baselineTotal, a.currency), formatMoney(result.offerTotal, b.currency)],
  ];
  return (
    <div className="outcome-figures">
      <table>
        <caption>
          {input.quantity} requested · {a.currency}
          {a.currency !== b.currency ? " / " + b.currency : ""}
        </caption>
        <thead>
          <tr>
            <th scope="col">Quote</th>
            <th scope="col">Alternative</th>
            <th scope="col">Offer</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, left, right]) => (
            <tr key={k}>
              <th scope="row">{k}</th>
              <td>{left}</td>
              <td>{right}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!!result.issues.length && <p className="problem">{result.issues.join(" ")}</p>}
      {result.status === "cancelled" ? (
        <p>This cancellation removes the line from both savings totals.</p>
      ) : (
        <>
          {p.invoice && (
            <div className="outcome-metric">
              <span>Invoice {p.invoice}</span>
              <b>{formatMoney(input.invoiceTotal ?? null, b.currency)}</b>
            </div>
          )}
          {result.estimated != null && (
            <div className="outcome-metric">
              <span>Quoted saving</span>
              <b>{formatMoney(result.estimated, a.currency)}</b>
            </div>
          )}
          {result.verified != null && (
            <div className="outcome-metric verified">
              <span>Verified saving</span>
              <b>{formatMoney(result.verified, a.currency)}</b>
            </div>
          )}
          {result.verified != null && result.estimated != null && result.verified !== result.estimated && (
            <p>
              The invoice is {formatMoney(Math.abs(result.verified - result.estimated), a.currency)}{" "}
              {result.verified < result.estimated ? "above" : "below"} the offer.
            </p>
          )}
        </>
      )}
    </div>
  );
}
type Submit = (text: string) => Promise<void>;
function OrderForm({
  cases,
  fromCase,
  demo,
  review,
}: {
  cases: Case[];
  fromCase: string;
  demo: boolean;
  review: Submit;
}) {
  const [caseId, link] = useState(fromCase);
  const item = cases.find((c) => c.id === caseId);
  const number = (k: string) => (typeof item?.values[k] === "number" ? String(item.values[k]) : "");
  const example = demo && caseId === "E001";
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const fields = columns.map((k) => String(form.get(k) ?? ""));
    fields[3] = "1";
    fields[4] = caseId;
    fields[17] = "No";
    fields[19] = fields[8];
    void review(csv([columns, fields]));
  }
  return (
    <form onSubmit={submit}>
      <p>
        Use comparable products, delivery dates and tax terms. Both quotes are frozen once you save the order.
        An invoice can be added later.
      </p>
      <label>
        Linked review case
        <select value={caseId} onChange={(e) => link(e.target.value)}>
          <option value="">No linked case</option>
          {cases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title} · {c.id.slice(0, 12)}
            </option>
          ))}
        </select>
      </label>
      <div className="outcome-fields">
        <label>
          Source system
          <input name="Source" maxLength={100} required defaultValue={demo ? "Sample" : ""} />
        </label>
        <label>
          Order ID
          <input name="Order" maxLength={100} required />
        </label>
        <label>
          Line ID
          <input name="Line" maxLength={100} required defaultValue={demo ? "1" : ""} />
        </label>
      </div>
      <div key={caseId}>
        <div className="outcome-fields">
          <label>
            Product title
            <input name="Title" maxLength={400} required defaultValue={item?.title ?? ""} />
          </label>
          <label>
            Quantity
            <input
              name="Quantity"
              type="number"
              min={1}
              step={1}
              required
              defaultValue={example ? "10" : ""}
            />
          </label>
          <label>
            Currency
            <select name="Currency" required defaultValue={String(item?.values.currency ?? "")}>
              <option value="">Select currency</option>
              {["GBP", "AUD", "USD", "EUR"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="outcome-pair">
          {["Baseline", "Offer"].map((side, i) => (
            <div key={side}>
              <h3>{i === 0 ? "Approved alternative" : "Supplier offer"}</h3>
              <label>
                Product code
                <input
                  name={i ? "OfferProduct" : "Product"}
                  maxLength={100}
                  required
                  defaultValue={example ? "BOOK-01" : ""}
                />
              </label>
              <label>
                Units per pack
                <input
                  name={side + "Pack"}
                  type="number"
                  min={1}
                  step={1}
                  required
                  defaultValue={demo ? "1" : ""}
                />
              </label>
              <label>
                Pack price
                <input
                  name={side + "Unit"}
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  defaultValue={number(i ? "price" : "alternative")}
                />
              </label>
              <label>
                Freight
                <input
                  name={side + "Freight"}
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  defaultValue={example ? (i ? "15" : "0") : ""}
                />
              </label>
              <label>
                Available
                <select name={side + "Available"} required defaultValue={example ? "Yes" : ""}>
                  <option value="">Confirm availability</option>
                  <option>Yes</option>
                  <option>No</option>
                </select>
              </label>
            </div>
          ))}
        </div>
      </div>
      <button type="submit" className="solid">
        Preview order
      </button>
    </form>
  );
}

const costFields = [
  [9, "Alternative pack price"],
  [11, "Alternative freight"],
  [12, "Offer pack price"],
  [14, "Offer freight"],
] as const;
function missingCosts(line: PurchaseLine) {
  const row = purchaseRow(line);
  return costFields.filter(([i]) => row[i] === "");
}
function Correction({ line, cancel, review }: { line: PurchaseLine; cancel: boolean; review: Submit }) {
  const row = purchaseRow(line);
  const missing = missingCosts(line);
  const fillCosts = !cancel && missing.length > 0;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const revision = [...row];
    revision[3] = line.revision + 1;
    if (cancel) revision[17] = "Yes";
    else if (fillCosts) for (const [i] of missing) revision[i] = String(form.get(String(i)));
    else {
      revision[15] = String(form.get("ref"));
      revision[16] = String(form.get("total"));
    }
    void review(csv([columns, revision]));
  }
  return (
    <form onSubmit={submit}>
      <p>
        {line.title} · {line.source} · {line.order} / {line.line} · {line.input.offer.currency}
      </p>
      {cancel ? (
        <p>
          Cancellation removes this line from savings totals permanently. Its earlier revisions stay in the
          ledger.
        </p>
      ) : fillCosts ? (
        <>
          <p>Enter the missing quote costs. Existing prices and invoice details stay unchanged.</p>
          <div className="outcome-fields">
            {missing.map(([i, title]) => (
              <label key={i}>
                {title}
                <input required name={String(i)} type="number" min="0" step="0.01" />
              </label>
            ))}
          </div>
        </>
      ) : (
        <>
          <p>
            Enter the total delivered charge, including freight, fees and any credits. This creates revision{" "}
            {line.revision + 1}.
          </p>
          <div className="outcome-fields">
            <label>
              Invoice reference
              <input name="ref" required maxLength={100} defaultValue={line.invoice} />
            </label>
            <label>
              Invoice total
              <input
                name="total"
                required
                type="number"
                min="0"
                step="0.01"
                defaultValue={price(line.input.invoiceTotal)}
              />
            </label>
          </div>
        </>
      )}
      <button type="submit" className="solid">
        {cancel ? "Preview cancellation" : fillCosts ? "Preview missing costs" : "Preview invoice"}
      </button>
    </form>
  );
}
