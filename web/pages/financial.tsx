import React, { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, money } from "../api";
import { useLoad, useCase, canWrite } from "../shared";
import { LinkEditor, type LinkDraft } from "./evidence";
import { Citation } from "./library";
import { Plus, X } from "../icons";

const blank = () => ({
  name: "", description: "",
  config: { period: { from: "", to: "" }, lines: [{ key: "", label: "", category: "", multiplier: 1, basis: "" }], less: [], adjustments: [], interest: null, assumptions: [] },
});

export function Financial() {
  const { kase, reload: reloadCase } = useCase();
  const [data, reload] = useLoad<any>(() => api(`/cases/${kase.id}/financial`), [kase.id]);
  const [edit, setEdit] = useState<any | null>(null);
  const [cmp, setCmp] = useState<number[]>([]);
  const [busy, setBusy] = useState(0);
  const write = canWrite(kase.role);
  if (!data) return <div className="pad">Loading…</div>;
  const runIt = async (id: number) => { setBusy(id); await api(`/scenarios/${id}/run`, { method: "POST" }); setBusy(0); reload(); reloadCase(); };
  const toggleCmp = (id: number) => setCmp(cmp.includes(id) ? cmp.filter((x) => x !== id) : [...cmp, id].slice(-2));
  return (
    <div className="pad">
      <h1>Financial scenarios</h1>
      <p className="muted">Scenarios run against the same financial records. Each run saves an immutable report version with its source data, period, assumptions, adjustments, calculation and result. Re-running creates a new version; claims keep citing the version their author selected.</p>

      <div className="h3">Financial records</div>
      {data.categories.length ? (
        <table className="tbl compact">
          <thead><tr><th>Category</th><th className="num">Rows</th><th className="num">Total</th></tr></thead>
          <tbody>{data.categories.map((c: any) => <tr key={c.category}><td>{c.category}</td><td className="num">{c.n}</td><td className="num">{money(c.total)}</td></tr>)}</tbody>
        </table>
      ) : <div className="empty">No transactions yet. Import a CSV ledger (date, reference, description, category, amount) in the <Link to={`/cases/${kase.id}/library/financial`}>Financial library</Link>.</div>}

      <div className="row between mt"><div className="h3">Scenarios</div>{write && <button onClick={() => setEdit(blank())}><Plus /> New scenario</button>}</div>
      {edit && <ScenarioForm s={edit} categories={data.categories.map((c: any) => c.category)} onDone={() => { setEdit(null); reload(); }} />}
      <div className="evgrid">
        {data.scenarios.map((s: any) => (
          <div key={s.id} className="card">
            <div className="row between"><b>{s.name}</b>{write && <span className="row gap"><button className="link" onClick={() => setEdit(s)}>Edit</button><button disabled={busy === s.id} onClick={() => runIt(s.id)}>{busy === s.id ? "Running…" : "Run scenario"}</button></span>}</div>
            <div className="small muted">{s.description}</div>
            <div className="small">Period {s.config.period.from} to {s.config.period.to} · {s.config.lines.map((l: any) => l.category).join(", ")}{s.config.less?.length ? ` less ${s.config.less.map((l: any) => l.category).join(", ")}` : ""}{s.config.interest ? ` · interest ${s.config.interest.rate_pa}% p.a.` : ""}</div>
            <table className="tbl compact mt">
              <thead><tr><th>Compare</th><th>Report</th><th>Run</th><th className="num">Result</th></tr></thead>
              <tbody>
                {s.reports.map((r: any) => (
                  <tr key={r.id}>
                    <td><input type="checkbox" aria-label={`Compare ${r.ref}`} checked={cmp.includes(r.id)} onChange={() => toggleCmp(r.id)} /></td>
                    <td><Link to={`/cases/${kase.id}/reports/${r.id}`}>{r.ref}</Link></td>
                    <td className="small">{r.created_at}</td>
                    <td className="num">{money(r.result)}</td>
                  </tr>
                ))}
                {!s.reports.length && <tr><td colSpan={4} className="muted small">Not run yet.</td></tr>}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      {cmp.length === 2 && <Compare ids={cmp} />}
      {cmp.length === 1 && <div className="muted small mt">Select one more report to compare.</div>}

      <div className="h3 mt">Transactions</div>
      <table className="tbl compact">
        <thead><tr><th>Date</th><th>Ref</th><th>Description</th><th>Category</th><th className="num">Amount</th><th>Source</th></tr></thead>
        <tbody>{data.transactions.map((t: any) => (
          <tr key={t.id}><td>{t.tx_date}</td><td>{t.reference}</td><td>{t.description}</td><td>{t.category}</td><td className="num">{money(t.amount)}</td>
            <td className="small"><Link to={`/cases/${kase.id}/documents/${t.document_id}`}>{t.doc_title}</Link> row {t.row_no}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Compare({ ids }: { ids: number[] }) {
  const [a] = useLoad<any>(() => api(`/reports/${ids[0]}`), [ids[0]]);
  const [b] = useLoad<any>(() => api(`/reports/${ids[1]}`), [ids[1]]);
  if (!a || !b) return null;
  const keys = [...new Set([...a.snapshot.calculation.map((l: any) => l.key), ...b.snapshot.calculation.map((l: any) => l.key)])];
  const val = (r: any, k: string) => r.snapshot.calculation.find((l: any) => l.key === k);
  return (
    <div className="card mt">
      <div className="h3">Comparison: {a.ref} vs {b.ref}</div>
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

function ScenarioForm({ s, categories, onDone }: { s: any; categories: string[]; onDone: () => void }) {
  const { kase } = useCase();
  const [f, setF] = useState(() => JSON.parse(JSON.stringify(s)));
  const [err, setErr] = useState("");
  const c = f.config;
  const setC = (patch: any) => setF({ ...f, config: { ...c, ...patch } });
  const rows = (k: "lines" | "less" | "adjustments", fields: [string, string, string?][]) => (
    <div>
      {(c[k] || []).map((l: any, i: number) => (
        <div key={i} className="linkrow">
          {fields.map(([name, ph, type]) => name === "category"
            ? <select key={name} value={l.category} onChange={(e) => setC({ [k]: c[k].map((x: any, j: number) => (j === i ? { ...x, category: e.target.value } : x)) })}><option value="">Category…</option>{categories.map((x) => <option key={x}>{x}</option>)}</select>
            : <input key={name} type={type || "text"} step="any" placeholder={ph} value={l[name] ?? ""} onChange={(e) => setC({ [k]: c[k].map((x: any, j: number) => (j === i ? { ...x, [name]: type === "number" ? Number(e.target.value) : e.target.value } : x)) })} />)}
          <button type="button" className="link danger" aria-label="Remove row" onClick={() => setC({ [k]: c[k].filter((_: any, j: number) => j !== i) })}><X size={14} /></button>
        </div>
      ))}
      <button type="button" className="link small" onClick={() => setC({ [k]: [...(c[k] || []), {}] })}>+ Add row</button>
    </div>
  );
  return (
    <form className="card mt" onSubmit={async (e) => {
      e.preventDefault();
      try {
        const body = { name: f.name, description: f.description, config: { ...c, assumptions: (c.assumptions || []).filter(Boolean) } };
        if (f.id) await api(`/scenarios/${f.id}`, { method: "PATCH", body }); else await api(`/cases/${kase.id}/scenarios`, { body });
        onDone();
      } catch (x: any) { setErr(x.message); }
    }}>
      <div className="row gap"><input className="grow" required placeholder="Scenario name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
      <textarea className="mt" rows={2} placeholder="Description" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="row gap mt"><label>Period from <input type="date" required value={c.period.from} onChange={(e) => setC({ period: { ...c.period, from: e.target.value } })} /></label><label>to <input type="date" required value={c.period.to} onChange={(e) => setC({ period: { ...c.period, to: e.target.value } })} /></label></div>
      <div className="h4 mt">Add: categories included</div>{rows("lines", [["key", "line key"], ["label", "label"], ["category", ""], ["multiplier", "× multiplier", "number"], ["basis", "basis (e.g. cl. 8.5)"]])}
      <div className="h4 mt">Less: deductions</div>{rows("less", [["key", "line key"], ["label", "label"], ["category", ""], ["basis", "basis"]])}
      <div className="h4 mt">Adjustments</div>{rows("adjustments", [["key", "line key"], ["label", "label"], ["amount", "amount", "number"], ["reason", "reason"]])}
      <div className="h4 mt">Interest</div>
      <div className="row gap">
        <input type="number" step="any" placeholder="rate % p.a." value={c.interest?.rate_pa ?? ""} onChange={(e) => setC({ interest: e.target.value ? { ...(c.interest || {}), rate_pa: Number(e.target.value) } : null })} />
        <input type="date" value={c.interest?.from ?? ""} onChange={(e) => setC({ interest: { ...(c.interest || {}), from: e.target.value } })} />
        <input type="date" value={c.interest?.to ?? ""} onChange={(e) => setC({ interest: { ...(c.interest || {}), to: e.target.value } })} />
        <input placeholder="basis" value={c.interest?.basis ?? ""} onChange={(e) => setC({ interest: { ...(c.interest || {}), basis: e.target.value } })} />
      </div>
      <div className="h4 mt">Assumptions (one per line)</div>
      <textarea rows={3} value={(c.assumptions || []).join("\n")} onChange={(e) => setC({ assumptions: e.target.value.split("\n") })} />
      {err && <div className="error">{err}</div>}
      <div className="row gap mt"><button>Save scenario</button><button type="button" className="secondary" onClick={onDone}>Cancel</button></div>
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
  const [err, setErr] = useState("");
  const write = canWrite(kase.role);
  if (!r) return <div className="pad">Loading…</div>;
  const s = r.snapshot;
  const save = async () => {
    try {
      await api(`/cases/${kase.id}/evidence`, { body: { report_id: r.id, scope: extract!.scope, key: extract!.key, table: "calculation", explanation, links: links.filter((l) => l.claim_id) } });
      setExtract(null); setLinks([]); setExplanation(""); reload(); reloadCase();
    } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="pad">
      <div className="muted small"><Link to={`/cases/${kase.id}/scenarios`}>Financial scenarios</Link></div>
      <h1>{r.ref}: {s.scenario.name}</h1>
      {r.newer_version_available && <div className="notice">A newer run exists ({r.latest_ref}). This version is unchanged and remains citable.</div>}
      <div className="grid2">
        <div className="card small">
          <div><b>Generated:</b> {s.generated_at}</div>
          <div><b>Period:</b> {s.period.from} to {s.period.to}</div>
          <div><b>Source data:</b> {s.sources.map((x: any) => <span key={x.document_id}><Link to={`/cases/${kase.id}/documents/${x.document_id}`}>{x.title}</Link> ({x.version}) </span>)}</div>
          <div><b>Assumptions:</b><ul>{s.assumptions.map((a: string) => <li key={a}>{a}</li>)}</ul></div>
          {s.adjustments.length > 0 && <div><b>Adjustments:</b><ul>{s.adjustments.map((a: any) => <li key={a.key}>{a.label}: {money(a.amount)} ({a.reason})</li>)}</ul></div>}
        </div>
        <div className="card">
          <div className="small muted">Result</div>
          <div className="result">{money(s.result)}</div>
          {write && <div className="row gap wrap mt">
            <button className="secondary" onClick={() => setExtract({ scope: "report", label: "whole report" })}>Extract whole report</button>
            <button className="secondary" onClick={() => setExtract({ scope: "table", label: "calculation table" })}>Extract calculation table</button>
          </div>}
        </div>
      </div>
      {extract && (
        <div className="card mt extract">
          <div className="h3">Extract {extract.label} of {r.ref} as evidence</div>
          <label className="block">What this evidence shows<textarea rows={2} value={explanation} onChange={(e) => setExplanation(e.target.value)} /></label>
          <LinkEditor claims={kase.claims} links={links} onChange={setLinks} />
          {err && <div className="error">{err}</div>}
          <div className="row gap mt"><button onClick={save}>Save evidence item</button><button className="secondary" onClick={() => setExtract(null)}>Cancel</button></div>
        </div>
      )}
      <div className="h3 mt">Calculation</div>
      <table className="tbl">
        <thead><tr><th>Line</th><th>Item</th><th>Calculation</th><th>Basis</th><th className="num">Amount</th><th /></tr></thead>
        <tbody>{s.calculation.map((l: any) => (
          <tr key={l.key} className={`${l.kind === "result" ? "total" : ""} ${focus === l.key ? "hl-row" : ""}`}>
            <td><code>{l.key}</code></td><td>{l.label}</td><td className="small">{l.formula}{l.rows.length > 0 && <div className="muted">source rows {l.rows.join(", ")}</div>}</td><td className="small">{l.basis}</td><td className="num">{money(l.value)}</td>
            <td>{write && <button className="link small" onClick={() => setExtract({ scope: "result", key: l.key, label: `line "${l.key}"` })}>Extract</button>}</td>
          </tr>
        ))}</tbody>
      </table>
      <div className="h3 mt">Transactions used ({s.transactions.length})</div>
      <table className="tbl compact">
        <thead><tr><th>Row</th><th>Date</th><th>Ref</th><th>Description</th><th>Category</th><th className="num">Amount</th></tr></thead>
        <tbody>{s.transactions.map((t: any) => <tr key={t.id}><td>{t.row_no}</td><td>{t.tx_date}</td><td>{t.reference}</td><td>{t.description}</td><td>{t.category}</td><td className="num">{money(t.amount)}</td></tr>)}</tbody>
      </table>
      {r.evidence.length > 0 && <><div className="h3 mt">Evidence extracted from this report</div>{r.evidence.map((e: any) => <div key={e.id} className="row gap"><Citation e={e} /> <span className="small muted">{e.links.map((l: any) => `${l.claim_ref} ${l.relation}`).join(", ")}</span></div>)}</>}
    </div>
  );
}
