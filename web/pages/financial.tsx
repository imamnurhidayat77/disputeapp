import { areaTile } from "../areas";
import React, { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, money, fmtDate, fmtDateTime, label } from "../api";
import { useLoad, useCase, canWrite, PageHead, useAction, ErrorBox, useTrash, useUnsaved } from "../shared";
import { LinkEditor, type LinkDraft } from "./evidence";
import { Citation } from "./library";
import { Plus, X, ArrowLeft, Alert } from "../icons";
import { DateInput, Help, PageSkeleton, SkeletonLines } from "../ui";

// Starting points for common calculations; ledger categories are guessed from their names and can be changed.
export const guess = (cats: string[], ...words: string[]) => words.map((w) => cats.find((c) => c.toLowerCase().includes(w))).find(Boolean) || "";
const TEMPLATES: { key: string; title: string; body: string; make: (cats: string[]) => any }[] = [
  { key: "payment", title: "Unpaid amounts", body: "Amounts claimed less payments received.",
    make: (cats) => ({ ...blank(), name: "Unpaid amounts", config: { ...blank().config,
      lines: [{ label: "Amounts claimed", category: guess(cats, "claim", "invoice", "certif"), multiplier: 1, basis: "" }],
      less: [{ label: "Payments received", category: guess(cats, "payment", "paid", "receipt"), basis: "" }] } }) },
  { key: "interest", title: "Unpaid amounts + interest", body: "As above, with simple interest on the balance.",
    make: (cats) => { const t = TEMPLATES[0].make(cats); return { ...t, name: "Unpaid amounts with interest", config: { ...t.config, interest: { rate_pa: 10, from: "", to: "", basis: "" } } }; } },
  { key: "delay", title: "Delay costs", body: "A daily cost multiplied by the number of days of delay.",
    make: (cats) => ({ ...blank(), name: "Delay costs", config: { ...blank().config,
      lines: [{ label: "Delay costs", category: guess(cats, "delay", "prolong", "time"), multiplier: 1, basis: "" }],
      assumptions: ["Set the multiplier to the number of days if the ledger holds a daily rate."] } }) },
  { key: "blank", title: "Start from scratch", body: "An empty scenario with one line.", make: () => blank() },
];

/** Ledger categories come from the user's CSV ("progress_claim"); show them as words ("Progress claim"). */
export const cat = (c?: string) => (c ? c.replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase()) : "");

const blank = () => ({
  name: "", description: "",
  config: { period: { from: "", to: "" }, lines: [{ label: "", category: "", multiplier: 1, basis: "" }], less: [], adjustments: [], interest: null, assumptions: [] },
});

export function Financial() {
  const { kase, reload: reloadCase } = useCase();
  const [data, reload, loadErr] = useLoad<any>(() => api(`/cases/${kase.id}/financial`), [kase.id]);
  const [cmp, setCmp] = useState<number[]>([]);
  const [busy, setBusy] = useState(0);
  const { err, run } = useAction();
  const write = canWrite(kase.role);
  const trash = useTrash();
  const del = async (s: any) => { if (await trash(`/scenarios/${s.id}`, `the scenario "${s.name}"`, <>Its saved reports{s.reports.length ? ` (${s.reports.length})` : ""} and any evidence taken from them go too. You can restore it from the Trash of this case.</>)) { reload(); reloadCase(); } };
  if (loadErr) return <div className="pad"><ErrorBox msg={loadErr} /></div>;
  if (!data) return <PageSkeleton kind="cards" />;
  const runIt = async (id: number) => { setBusy(id); await run(async () => { await api(`/scenarios/${id}/run`, { method: "POST" }); reload(); reloadCase(); }); setBusy(0); };
  const toggleCmp = (id: number) => setCmp(cmp.includes(id) ? cmp.filter((x) => x !== id) : [...cmp, id].slice(-2));
  const total = data.categories.reduce((n: number, c: any) => n + c.n, 0);
  return (
    <div className="pad">
      <PageHead icon={areaTile("scenarios")} title="Financial scenarios" lead="Work out how much is owed from your financial records. Each time you run a calculation, the result is saved as a report (FR-1, FR-2…) that never changes, so a claim can point to exactly the figures it used.">
        {write && data.categories.length > 0 && <Link className="btn" to={`/cases/${kase.id}/scenarios/new`}><Plus size={15} />New scenario</Link>}
      </PageHead>
      <ErrorBox msg={err} />

      <section className="section">
        <div className="sectionhead"><div className="h3 nomb">Financial records</div>{total > 0 && <span className="muted small">{total} entries from your imported spreadsheet, grouped by type</span>}</div>
        {data.categories.length ? (
          <table className="tbl compact">
            <thead><tr><th>Type of amount</th><th className="num">Entries</th><th className="num">Total</th></tr></thead>
            <tbody>{data.categories.map((c: any) => <tr key={c.category}><td>{cat(c.category)}</td><td className="num">{c.n}</td><td className="num">{money(c.total)}</td></tr>)}</tbody>
          </table>
        ) : <div className="empty"><b>No transactions yet.</b><div>Import a CSV ledger or bank statement with the columns date and amount (or debit and credit), and reference, description and category if you have them, into the <Link to={`/cases/${kase.id}/library/financial`}>Financial library</Link>. Scenarios can be created once records exist.</div></div>}
      </section>

      {data.categories.length > 0 && <section className="section">
        <div className="sectionhead"><div className="h3 nomb">Scenarios</div>{data.scenarios.some((s: any) => s.reports.length) && <span className="muted small">Tick two report versions to compare them side by side.</span>}</div>
        {!data.scenarios.length && (write ? <>
          <p className="muted nomt">A scenario is one way of working out the amount owed. Pick what you want to calculate:</p>
          <div className="quickstart">
            {TEMPLATES.map((t) => (
              <Link key={t.key} className="qs-card" to={`/cases/${kase.id}/scenarios/new?template=${t.key}`}>
                <span className="qs-title">{t.title}</span><span className="muted small">{t.body}</span>
              </Link>
            ))}
          </div>
        </> : <div className="empty">No calculations yet.</div>)}
        <div className="evgrid">
          {data.scenarios.map((s: any) => (
            <div key={s.id} className="card">
              <div className="row between gap"><span className="h3 nomb">{s.name}</span>{write && <span className="row gap"><button className="link small danger" aria-label={`Delete scenario ${s.name}`} onClick={() => del(s)}>Delete</button><Link className="btn secondary sm" to={`/cases/${kase.id}/scenarios/${s.id}/edit`}>Edit</Link><button className={s.reports.length ? "secondary sm" : "sm"} disabled={busy === s.id} onClick={() => runIt(s.id)}>{busy === s.id ? "Running…" : s.reports.length ? "Run again" : "Run"}</button></span>}</div>
              {s.description && <div className="small muted">{s.description}</div>}
              <div className="small mt">{fmtDate(s.config.period.from)} to {fmtDate(s.config.period.to)} · {s.config.lines.map((l: any) => cat(l.category)).filter(Boolean).join(", ")}{s.config.less?.length ? ` minus ${s.config.less.map((l: any) => cat(l.category).toLowerCase()).join(", ")}` : ""}{s.config.interest?.rate_pa ? ` · interest ${s.config.interest.rate_pa}% p.a.` : ""}</div>
              <table className="tbl compact mt">
                <thead><tr><th className="iconcol"><span className="sr">Compare</span></th><th>Report</th><th>Run</th><th className="num">Result</th></tr></thead>
                <tbody>
                  {s.reports.map((r: any) => (
                    <tr key={r.id}>
                      <td className="iconcol"><input type="checkbox" aria-label={`Compare ${r.ref}`} checked={cmp.includes(r.id)} onChange={() => toggleCmp(r.id)} /></td>
                      <td><Link to={`/cases/${kase.id}/reports/${r.id}`}>{r.ref}</Link></td>
                      <td className="small muted">{fmtDateTime(r.created_at)}</td>
                      <td className="num">{money(r.result)}</td>
                    </tr>
                  ))}
                  {!s.reports.length && <tr><td colSpan={4} className="muted small">Not run yet.</td></tr>}
                </tbody>
              </table>
            </div>
          ))}
        </div>
        {cmp.length === 2 && <Compare ids={cmp} onClose={() => setCmp([])} />}
        {cmp.length === 1 && <div className="muted small mt">Tick one more report to compare.</div>}
      </section>}

      {data.transactions.length > 0 && <details className="section disclosure">
        <summary>All transactions ({data.transactions.length})</summary>
        <table className="tbl compact mt">
          <thead><tr><th>Date</th><th>Ref</th><th>Description</th><th>Category</th><th className="num">Amount</th><th>Source</th></tr></thead>
          <tbody>{data.transactions.map((t: any) => (
            <tr key={t.id}><td className="nowrap">{fmtDate(t.tx_date)}</td><td>{t.reference}</td><td>{t.description}</td><td>{cat(t.category)}</td><td className="num">{money(t.amount)}</td>
              <td className="small"><Link to={`/cases/${kase.id}/documents/${t.document_id}`}>{t.doc_title}</Link>, row {t.row_no}</td></tr>
          ))}</tbody>
        </table>
      </details>}
    </div>
  );
}

function Compare({ ids, onClose }: { ids: number[]; onClose: () => void }) {
  const [a] = useLoad<any>(() => api(`/reports/${ids[0]}`), [ids[0]]);
  const [b] = useLoad<any>(() => api(`/reports/${ids[1]}`), [ids[1]]);
  if (!a || !b) return null;
  const keys = [...new Set([...a.snapshot.calculation.map((l: any) => l.key), ...b.snapshot.calculation.map((l: any) => l.key)])];
  const val = (r: any, k: string) => r.snapshot.calculation.find((l: any) => l.key === k);
  return (
    <div className="card mt">
      <div className="row between"><div className="h3 nomb">Comparison: {a.ref} vs {b.ref}</div><button className="iconbtn" aria-label="Close comparison" onClick={onClose}><X /></button></div>
      <table className="tbl compact">
        <thead><tr><th>Line</th><th className="num">{a.ref}<div className="small muted">{a.scenario}</div></th><th className="num">{b.ref}<div className="small muted">{b.scenario}</div></th><th className="num">Difference</th></tr></thead>
        <tbody>{keys.map((k) => {
          const x = val(a, k), y = val(b, k);
          return <tr key={k} className={k === "result" ? "total" : ""}><td>{(x || y).label}</td><td className="num">{x ? money(x.value) : "—"}</td><td className="num">{y ? money(y.value) : "—"}</td><td className="num">{money((y?.value || 0) - (x?.value || 0))}</td></tr>;
        })}</tbody>
      </table>
      <div className="grid2 small mt">
        <div><b>Assumptions ({a.ref})</b><ul>{a.snapshot.assumptions.map((x: string) => <li key={x}>{x}</li>)}</ul></div>
        <div><b>Assumptions ({b.ref})</b><ul>{b.snapshot.assumptions.map((x: string) => <li key={x}>{x}</li>)}</ul></div>
      </div>
    </div>
  );
}

type Col = { name: string; label: string; type?: "number" | "category"; width: string; ph?: string; help?: string };
const LINE_COLS: Col[] = [
  { name: "label", label: "Line", width: "1.4fr", ph: "e.g. Unpaid progress claims" }, { name: "category", label: "Ledger category", type: "category", width: "1.2fr", help: "The category column from the imported ledger CSV. The line adds up every transaction in that category within the period." },
  { name: "multiplier", label: "Multiplier", type: "number", width: "6rem", ph: "1", help: "Usually 1. Use another number to scale the total, e.g. 0.5 for a half share or 21 for a daily rate times 21 days." }, { name: "basis", label: "Contract basis", width: "1fr", ph: "e.g. cl. 8.5" },
];
const LESS_COLS: Col[] = [
  { name: "label", label: "Deduction", width: "1.4fr", ph: "e.g. Retentions held" }, { name: "category", label: "Ledger category", type: "category", width: "1.2fr" }, { name: "basis", label: "Basis", width: "1fr" },
];
const ADJ_COLS: Col[] = [
  { name: "label", label: "Adjustment", width: "1.4fr" }, { name: "amount", label: "Amount", type: "number", width: "8rem" }, { name: "reason", label: "Reason", width: "1.2fr" },
];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30);

/** New or edited financial scenario: a full page, because the line grid needs room. */
export function ScenarioPage() {
  const { kase, reload: reloadCase } = useCase();
  const { scenarioId } = useParams();
  const nav = useNavigate();
  const [data, , loadErr] = useLoad<any>(() => api(`/cases/${kase.id}/financial`), [kase.id]);
  const back = `/cases/${kase.id}/scenarios`;
  const found = scenarioId ? data?.scenarios.find((x: any) => String(x.id) === scenarioId) : null;
  const cats: string[] = data ? data.categories.map((c: any) => c.category) : [];
  const [qs] = useSearchParams();
  const [tpl, setTpl] = useState(TEMPLATES.some((t) => t.key === qs.get("template")) ? qs.get("template")! : "payment");
  return (
    <div className="pad">
      <Link to={back} className="backlink"><ArrowLeft size={14} />Financial scenarios</Link>
      <PageHead icon={areaTile("scenarios")} title={scenarioId ? `Edit scenario${found ? `: ${found.name}` : ""}` : "New scenario"}
        lead={scenarioId ? "Changes apply to the next run. Existing report versions stay exactly as they were." : "Choose which amounts from your records count, what to subtract (such as payments already received) and any interest. Save it, then run it to get the result."} />
      <ErrorBox msg={loadErr || ""} />
      {!data && !loadErr && <SkeletonLines lines={6} />}
      {data && scenarioId && !found && <div className="error">This scenario no longer exists.</div>}
      {data && !scenarioId && (
        <div className="templates" role="radiogroup" aria-label="Start from a template">
          {TEMPLATES.map((t) => (
            <button key={t.key} type="button" role="radio" aria-checked={tpl === t.key} className={`template ${tpl === t.key ? "on" : ""}`} onClick={() => setTpl(t.key)}>
              <span className="tpl-title">{t.title}</span><span className="tpl-body">{t.body}</span>
            </button>
          ))}
        </div>
      )}
      {data && (found || !scenarioId) && <ScenarioForm key={tpl} s={found || TEMPLATES.find((t) => t.key === tpl)!.make(cats)} categories={cats} onDone={(changed) => { if (changed) reloadCase(); nav(back); }} />}
    </div>
  );
}

function ScenarioForm({ s, categories, onDone }: { s: any; categories: string[]; onDone: (changed: boolean) => void }) {
  const { kase } = useCase();
  const [f, setF] = useState(() => JSON.parse(JSON.stringify(s)));
  const [start] = useState(f);   // every edit makes a new object
  const saved = useUnsaved(f !== start);
  const { busy, err, setErr, run } = useAction();
  const c = f.config;
  const setC = (patch: any) => setF({ ...f, config: { ...c, ...patch } });
  const rows = (k: "lines" | "less" | "adjustments", cols: Col[], addLabel: string) => {
    const tpl = cols.map((x) => x.width).join(" ") + " 2rem";
    const list = c[k] || [];
    return (
      <div className="rowgrid">
        {list.length > 0 && <div className="rg-head" style={{ gridTemplateColumns: tpl }}>{cols.map((x) => <span key={x.name}>{x.label}{x.help && <Help>{x.help}</Help>}</span>)}<span /></div>}
        {list.map((l: any, i: number) => (
          <div key={i} className="rg-row" style={{ gridTemplateColumns: tpl }}>
            {cols.map((x) => {
              const upd = (v: any) => setC({ [k]: list.map((y: any, j: number) => (j === i ? { ...y, [x.name]: v } : y)) });
              return x.type === "category"
                ? <select key={x.name} aria-label={x.label} required value={l.category ?? ""} onChange={(e) => upd(e.target.value)}><option value="">Choose…</option>{categories.map((c) => <option key={c} value={c}>{cat(c)}</option>)}</select>
                : <input key={x.name} aria-label={x.label} type={x.type || "text"} step="any" placeholder={x.ph} required={x.name === "label" || x.name === "amount"} value={l[x.name] ?? ""} onChange={(e) => upd(x.type === "number" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value)} />;
            })}
            <button type="button" className="iconbtn sm" aria-label="Remove row" onClick={() => setC({ [k]: list.filter((_: any, j: number) => j !== i) })}><X size={14} /></button>
          </div>
        ))}
        <button type="button" className="link small addbtn" onClick={() => setC({ [k]: [...list, k === "lines" ? { multiplier: 1 } : {}] })}><Plus size={13} />{addLabel}</button>
      </div>
    );
  };
  // Line keys identify a line in citations (e.g. "FR-1 v2: unpaid_claims"); keep existing keys, derive new ones from the label.
  const used = new Set(["principal", "interest", "result"]);
  const withKeys = (list: any[] = [], prefix: string) => list.map((l, i) => {
    let key = l.key || slug(l.label || "") || `${prefix}_${i + 1}`;
    for (let n = 2; used.has(key); n++) key = `${(l.key || slug(l.label || "") || prefix)}_${n}`;
    used.add(key);
    return { ...l, key };
  });
  return (
    <form className="card formcard wide" onSubmit={async (e) => {
      e.preventDefault();
      if (!(c.lines || []).length) { setErr("Add at least one line to include."); return; }
      if (c.period.from > c.period.to) { setErr("The period must start before it ends."); return; }
      const body = { name: f.name, description: f.description, config: {
        ...c, lines: withKeys(c.lines, "line").map((l: any) => ({ ...l, multiplier: l.multiplier === "" || l.multiplier == null ? 1 : l.multiplier })),
        less: withKeys(c.less, "less"), adjustments: withKeys(c.adjustments, "adj"), assumptions: (c.assumptions || []).map((x: string) => x.trim()).filter(Boolean),
        interest: c.interest?.rate_pa ? c.interest : null,
      } };
      if (await run(() => (f.id ? api(`/scenarios/${f.id}`, { method: "PATCH", body }) : api(`/cases/${kase.id}/scenarios`, { body })))) { saved(); onDone(true); }
    }}>
      <ErrorBox msg={err} />
      <div className="grid2">
        <label className="block">Name<input required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Contractor's primary claim" /></label>
        <div className="grid2 tight">
          <label className="block">Period from<DateInput required value={c.period.from} max={c.period.to || undefined} onChange={(v) => setC({ period: { ...c.period, from: v } })} /></label>
          <label className="block">to<DateInput required value={c.period.to} min={c.period.from || undefined} onChange={(v) => setC({ period: { ...c.period, to: v } })} /></label>
        </div>
      </div>
      <label className="block">Description <span className="opt">optional</span><textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <div className="h4 mt">Included amounts</div>
      <p className="hint nomt">Each line adds up one type of amount from your records (for example, invoices) between the two dates.</p>
      {rows("lines", LINE_COLS, "Add a line")}
      <div className="h4 mt">Deductions <span className="opt">optional</span><Help>Ledger categories subtracted from the total, e.g. payments already received or retentions.</Help></div>
      {rows("less", LESS_COLS, "Add a deduction")}
      <div className="h4 mt">Adjustments <span className="opt">optional</span><Help>Fixed amounts added (positive) or taken off (negative) with a reason, for items that are not in the ledger.</Help></div>
      {rows("adjustments", ADJ_COLS, "Add an adjustment")}
      <div className="h4 mt">Interest <span className="opt">optional, simple interest</span></div>
      <div className="grid4">
        <label className="block">Rate (% p.a.)<input type="number" step="any" min="0" value={c.interest?.rate_pa ?? ""} onChange={(e) => setC({ interest: e.target.value ? { ...(c.interest || {}), rate_pa: Number(e.target.value) } : null })} /></label>
        <label className="block">From<DateInput disabled={!c.interest?.rate_pa} value={c.interest?.from ?? ""} onChange={(v) => setC({ interest: { ...(c.interest || {}), from: v } })} /></label>
        <label className="block">To<DateInput disabled={!c.interest?.rate_pa} value={c.interest?.to ?? ""} min={c.interest?.from || undefined} onChange={(v) => setC({ interest: { ...(c.interest || {}), to: v } })} /></label>
        <label className="block">Basis<input disabled={!c.interest?.rate_pa} placeholder="e.g. cl. 12.3" value={c.interest?.basis ?? ""} onChange={(e) => setC({ interest: { ...(c.interest || {}), basis: e.target.value } })} /></label>
      </div>
      <label className="block mt">Assumptions <span className="opt">one per line</span><textarea rows={3} value={(c.assumptions || []).join("\n")} onChange={(e) => setC({ assumptions: e.target.value.split("\n") })} /></label>
      <div className="row gap mt"><button disabled={busy}>{busy ? "Saving…" : "Save scenario"}</button><button type="button" className="secondary" onClick={() => onDone(false)}>Cancel</button></div>
    </form>
  );
}

export function ReportView() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const focus = sp.get("key");
  const { kase, reload: reloadCase } = useCase();
  const [r, reload] = useLoad<any>(() => api(`/reports/${id}`), [id]);
  const [extract, setExtract] = useState<{ scope: string; key?: string; label: string } | null>(null);
  const [links, setLinks] = useState<LinkDraft[]>([]);
  const [explanation, setExplanation] = useState("");
  const { busy, err, run } = useAction();
  const [saved, setSaved] = useState("");
  const write = canWrite(kase.role);
  if (!r) return <PageSkeleton kind="detail" />;
  const s = r.snapshot;
  const save = () => run(async () => {
    const ev = await api(`/cases/${kase.id}/evidence`, { body: { report_id: r.id, scope: extract!.scope, key: extract!.key, table: "calculation", explanation, links: links.filter((l) => l.claim_id) } });
    setSaved(`${ev.ref} saved to the evidence register.`); setExtract(null); setLinks([]); setExplanation(""); reload(); reloadCase();
  });
  const open = (x: { scope: string; key?: string; label: string }) => { setSaved(""); setExtract(x); };
  return (
    <div className="pad">
      <Link className="backlink" to={`/cases/${kase.id}/scenarios`}><ArrowLeft size={14} />Financial scenarios</Link>
      <PageHead icon={areaTile("scenarios")} title={`${r.ref}: ${s.scenario.name}`} lead={`Report version generated ${fmtDateTime(s.generated_at)}. This version never changes and can be cited.`} />
      {r.newer_version_available && <div className="notice small"><Alert size={14} /> A newer run exists ({r.latest_ref}). Claims citing this version keep this figure until their author switches.</div>}
      {saved && <div className="okmsg" role="status">{saved}</div>}
      <div className="grid2 top">
        <div className="card">
          <dl className="dl">
            <dt>Period</dt><dd>{fmtDate(s.period.from)} to {fmtDate(s.period.to)}</dd>
            <dt>Source data</dt><dd className="stack">{s.sources.map((x: any) => <span key={x.document_id}><Link to={`/cases/${kase.id}/documents/${x.document_id}`}>{x.title}</Link> <span className="muted">({x.version})</span></span>)}</dd>
            <dt>Assumptions</dt><dd>{s.assumptions.length ? <ul className="tight">{s.assumptions.map((a: string) => <li key={a}>{a}</li>)}</ul> : <span className="muted">None recorded</span>}</dd>
            {s.adjustments.length > 0 && <><dt>Adjustments</dt><dd><ul className="tight">{s.adjustments.map((a: any) => <li key={a.key}>{a.label}: {money(a.amount)}{a.reason ? ` (${a.reason})` : ""}</li>)}</ul></dd></>}
          </dl>
        </div>
        <div className="card">
          <div className="small muted">Result</div>
          <div className="result">{money(s.result)}</div>
          {write && <>
            <div className="small muted mt">Use this report as evidence for a claim:</div>
            <div className="row gap wrap mt-s">
              <button className="secondary" onClick={() => open({ scope: "report", label: "the whole report" })}>Extract whole report</button>
              <button className="secondary" onClick={() => open({ scope: "table", label: "the calculation table" })}>Extract calculation table</button>
            </div>
            <div className="hint">Or use Extract on a single line below.</div>
          </>}
        </div>
      </div>
      {extract && (
        <div className="card mt extract">
          <div className="h3">New evidence item: {extract.label} of {r.ref}</div>
          <label className="block">What this evidence shows<textarea rows={2} autoFocus value={explanation} onChange={(e) => setExplanation(e.target.value)} /></label>
          <div className="h4">Link to claims <span className="opt">optional</span></div>
          <LinkEditor claims={kase.claims} links={links} onChange={setLinks} />
          <ErrorBox msg={err} />
          <div className="row gap mt"><button disabled={busy} onClick={save}>{busy ? "Saving…" : "Save evidence"}</button><button className="secondary" onClick={() => setExtract(null)}>Cancel</button></div>
        </div>
      )}
      <div className="h3 mt">Calculation</div>
      <table className="tbl">
        <thead><tr><th>Line</th><th>Item</th><th>Calculation</th><th>Basis</th><th className="num">Amount</th><th /></tr></thead>
        <tbody>{s.calculation.map((l: any) => (
          <tr key={l.key} className={`${l.kind === "result" ? "total" : ""} ${focus === l.key ? "hl-row" : ""}`}>
            <td><code className="key">{l.key}</code></td><td>{l.label}</td><td className="small">{l.formula}{l.rows.length > 0 && <div className="muted">source rows {l.rows.join(", ")}</div>}</td><td className="small">{l.basis}</td><td className="num">{money(l.value)}</td>
            <td className="rowactions">{write && <button className="link small" onClick={() => open({ scope: "result", key: l.key, label: `"${l.label}"` })}>Extract</button>}</td>
          </tr>
        ))}</tbody>
      </table>
      <details className="section disclosure">
      <summary>Transactions used ({s.transactions.length})</summary>
      <table className="tbl compact mt">
        <thead><tr><th>Row</th><th>Date</th><th>Ref</th><th>Description</th><th>Category</th><th className="num">Amount</th></tr></thead>
        <tbody>{s.transactions.map((t: any) => <tr key={t.id}><td>{t.row_no}</td><td className="nowrap">{fmtDate(t.tx_date)}</td><td>{t.reference}</td><td>{t.description}</td><td>{cat(t.category)}</td><td className="num">{money(t.amount)}</td></tr>)}</tbody>
      </table>
      </details>
      {r.evidence.length > 0 && <section className="section"><div className="h3">Evidence extracted from this report</div><ul className="plain">{r.evidence.map((e: any) => <li key={e.id}><Citation e={e} /> <span className="small muted">{e.links.map((l: any) => `${l.claim_ref} ${label(l.relation).toLowerCase()}`).join(", ")}</span></li>)}</ul></section>}
    </div>
  );
}
