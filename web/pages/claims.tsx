import React, { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, money } from "../api";
import { useLoad, useCase, canWrite } from "../shared";
import { EvidenceCard, Citation } from "./library";
import { Alert } from "../icons";

export function Claims() {
  const { kase, reload: reloadCase } = useCase();
  const [claims, reload] = useLoad<any[]>(() => api(`/cases/${kase.id}/claims`), [kase.id]);
  const [f, setF] = useState({ title: "", remedy_type: "financial" });
  const nav = useNavigate();
  return (
    <div className="pad">
      <h1>Claim Builder</h1>
      <table className="tbl">
        <thead><tr><th>Claim</th><th>Title</th><th>Remedy</th><th className="num">Amount</th><th>Amount status</th><th>Relationship</th><th>Evidence links</th><th>Status</th></tr></thead>
        <tbody>{claims?.map((c) => (
          <tr key={c.id}>
            <td><Link to={`/cases/${kase.id}/claims/${c.id}`}>{c.ref}</Link></td><td><Link to={`/cases/${kase.id}/claims/${c.id}`}>{c.title}</Link></td>
            <td>{c.remedy_type.replace("_", "-")}</td><td className="num">{money(c.amount)}</td><td>{c.amount_status}</td>
            <td className="small">{c.relation_type === "independent" ? "Independent" : `${c.relation_type} ${claims.find((x) => x.id === c.relation_claim_id)?.ref ?? ""}`}</td>
            <td>{c.links}</td><td><span className={`badge ${c.status}`}>{c.status.replace("_", " ")}</span>{c.approved_version ? <span className="small muted"> v{c.approved_version}</span> : ""}</td>
          </tr>
        ))}
        {claims && !claims.length && <tr><td colSpan={8} className="empty">No claims yet. Create the claims you expect to make; evidence and notes can then be linked to them.</td></tr>}</tbody>
      </table>
      {canWrite(kase.role) && (
        <form className="row gap mt" onSubmit={async (e) => { e.preventDefault(); const r = await api(`/cases/${kase.id}/claims`, { body: f }); reload(); reloadCase(); nav(`/cases/${kase.id}/claims/${r.id}`); }}>
          <input className="grow" required placeholder="New claim title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          <select value={f.remedy_type} onChange={(e) => setF({ ...f, remedy_type: e.target.value })}><option value="financial">Financial</option><option value="non_financial">Non-financial</option><option value="both">Financial and non-financial</option></select>
          <button>Create claim</button>
        </form>
      )}
    </div>
  );
}

/** Text with [EV-001] / [FR-2 v1: line] citations rendered as links to the original location. */
export function CitedText({ text, evidence, reports }: { text: string; evidence: any[]; reports: any[] }) {
  const { kase } = useCase();
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of (text || "").matchAll(/\[([^\]]+)\]/g)) {
    parts.push(text.slice(last, m.index));
    if (/^GAP:/i.test(m[1])) parts.push(<mark key={m.index} className="gap">{m[0]}</mark>);
    else parts.push(<span key={m.index}>[{m[1].split(/([;,])/).map((p, i) => {
      const [ref, key] = p.trim().split(":").map((x) => x.trim());
      const ev = evidence.find((e) => e.ref === ref);
      const rep = reports.find((r) => r.ref === ref);
      if (ev) return <Link key={i} className="cite" title={ev.citation} to={ev.report_id ? `/cases/${kase.id}/reports/${ev.report_id}?key=${ev.location.key || ""}` : `/cases/${kase.id}/documents/${ev.document_id}?ev=${ev.id}`}>{p}</Link>;
      if (rep) return <Link key={i} className="cite" to={`/cases/${kase.id}/reports/${rep.id}?key=${key || ""}`}>{p}</Link>;
      return <span key={i}>{p}</span>;
    })}]</span>);
    last = m.index! + m[0].length;
  }
  parts.push(text.slice(last));
  return <div className="prewrap">{parts}</div>;
}

export function ClaimBuilder() {
  const { id } = useParams();
  const { kase, reload: reloadCase } = useCase();
  const [c, reload] = useLoad<any>(() => api(`/claims/${id}`), [id]);
  const [tab, setTab] = useState("claim");
  if (!c) return <div className="pad">Loading…</div>;
  const refresh = () => { reload(); reloadCase(); };
  return (
    <div className="pad">
      <div className="muted small"><Link to={`/cases/${kase.id}/claims`}>Claim Builder</Link></div>
      <h1>{c.ref} {c.title} <span className={`badge ${c.status}`}>{c.status.replace("_", " ")}</span></h1>
      {c.changes_since_approval.length > 0 && (
        <div className="notice"><b><Alert /> Source material changed since approved version {c.versions[0].version_no}.</b> Review before regenerating or updating:
          <ul>{c.changes_since_approval.map((x: string) => <li key={x}>{x}</li>)}</ul></div>
      )}
      <div className="tabs" role="tablist">
        {[["claim", "Claim (4 sections)"], ["ai", "Summarise → Confirm → Draft"], ["inputs", `Evidence & notes (${c.evidence.length}/${c.notes.length})`], ["versions", `Approved versions (${c.versions.length})`]].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "tab on" : "tab"} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === "claim" && <ClaimForm c={c} onSaved={refresh} />}
      {tab === "ai" && <AiFlow c={c} onChange={refresh} goClaim={() => setTab("claim")} />}
      {tab === "inputs" && (
        <div className="grid2">
          <div><div className="h3">Linked evidence</div>{c.evidence.map((e: any) => <EvidenceCard key={e.id} e={e} onChange={refresh} />)}{!c.evidence.length && <div className="empty">No evidence linked. Extract passages in the libraries and link them to {c.ref}.</div>}</div>
          <div><div className="h3">Strategy notes (tagged + whole dispute)</div>{c.notes.map((n: any) => <div key={n.id} className="card"><b>{n.title}</b> <span className={`badge ${n.status}`}>{n.status.replace("_", " ")}</span><p className="prewrap small">{n.body}</p></div>)}</div>
        </div>
      )}
      {tab === "versions" && (
        <div>{c.versions.map((v: any) => (
          <div key={v.id} className="card">
            <div className="row between"><b>Version {v.version_no}</b><span className="small muted">approved {v.approved_at}</span></div>
            <div className="small">Amount {v.content.amount != null ? money(v.content.amount) : "non-financial"} ({v.content.amount_status}){v.content.amount_report_ref && <> from {v.content.amount_report_ref}: {v.content.amount_result_key}</>}</div>
            <div className="small mt"><b>Exact inputs:</b> notes {v.inputs.notes.map((n: any) => `"${n.title}" v${n.version_no}`).join(", ") || "none"}; evidence {v.inputs.evidence.map((e: any) => e.ref + (e.document_version ? ` (${e.document_version})` : "")).join(", ")}; reports {v.inputs.reports.map((r: any) => r.ref).join(", ") || "none"}</div>
            <details className="mt"><summary>Approved text</summary><CitedText text={`${v.content.summary}\n\n${v.content.detail}`} evidence={c.evidence} reports={c.reports} /></details>
          </div>
        ))}{!c.versions.length && <div className="empty">Not approved yet.</div>}</div>
      )}
    </div>
  );
}

function ClaimForm({ c, onSaved }: { c: any; onSaved: () => void }) {
  const { kase } = useCase();
  const write = canWrite(kase.role);
  const init = () => ({ ...c, attached_evidence: JSON.parse(c.attached_evidence || "[]") });
  const [f, setF] = useState<any>(init);
  const [msg, setMsg] = useState("");
  useEffect(() => setF(init()), [c]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    await api(`/claims/${c.id}`, { method: "PATCH", body: {
      title: f.title, remedy_type: f.remedy_type, amount: f.amount === "" || f.amount == null ? null : Number(f.amount), amount_basis: f.amount_basis, amount_status: f.amount_status, remedy_text: f.remedy_text,
      relation_type: f.relation_type, relation_claim_id: f.relation_claim_id ? Number(f.relation_claim_id) : null, relation_note: f.relation_note, summary: f.summary, detail: f.detail, attached_evidence: f.attached_evidence,
      amount_report_id: f.amount_report_id ? Number(f.amount_report_id) : null, amount_result_key: f.amount_result_key || null,
    } });
    setMsg("Saved."); onSaved();
  };
  const approve = async () => {
    try { await save(); const r = await api(`/claims/${c.id}/approve`, { body: { amount_status: f.amount_status } }); setMsg(`Approved as version ${r.version_no}, with the exact input versions recorded.`); onSaved(); }
    catch (e: any) { setMsg(e.message); }
  };
  const rep = c.reports.find((r: any) => r.id === Number(f.amount_report_id));
  return (
    <div className="claimform">
      <section className="card">
        <div className="h3">1. Claim Amount</div>
        <div className="row gap wrap">
          <label>Remedy type <select disabled={!write} value={f.remedy_type} onChange={set("remedy_type")}><option value="financial">Financial</option><option value="non_financial">Non-financial</option><option value="both">Both</option></select></label>
          {f.remedy_type !== "non_financial" && <label>Amount sought <input disabled={!write} type="number" step="0.01" value={f.amount ?? ""} onChange={set("amount")} /></label>}
          <label>Status <select disabled={!write} value={f.amount_status} onChange={set("amount_status")}><option value="provisional">Provisional</option><option value="confirmed">Confirmed</option></select></label>
          {f.remedy_type !== "non_financial" && <label>Calculated in <select disabled={!write} value={f.amount_report_id ?? ""} onChange={set("amount_report_id")}><option value="">No report</option>{c.reports.map((r: any) => <option key={r.id} value={r.id}>{r.ref} ({r.scenario})</option>)}</select></label>}
          {rep && <label>Line <select disabled={!write} value={f.amount_result_key ?? "result"} onChange={set("amount_result_key")}>{rep.snapshot.calculation.map((l: any) => <option key={l.key} value={l.key}>{l.key}: {money(l.value)}</option>)}</select></label>}
        </div>
        {rep?.newer_version_available && <div className="small warn-text">This claim cites {rep.ref}; {rep.latest_ref} is available. The citation will not change unless you select the new version.</div>}
        <label className="block">How it was calculated<textarea disabled={!write} rows={2} value={f.amount_basis ?? ""} onChange={set("amount_basis")} /></label>
        <label className="block">Outcome sought (including non-financial remedies)<textarea disabled={!write} rows={2} value={f.remedy_text ?? ""} onChange={set("remedy_text")} /></label>
        <div className="row gap wrap">
          <label>Relationship to other claims <select disabled={!write} value={f.relation_type} onChange={set("relation_type")}><option value="independent">Independent (adds to total)</option><option value="overlaps">Overlaps with</option><option value="alternative">Alternative to</option></select></label>
          {f.relation_type !== "independent" && <>
            <select disabled={!write} value={f.relation_claim_id ?? ""} onChange={set("relation_claim_id")}><option value="">Choose claim…</option>{kase.claims.filter((x: any) => x.id !== c.id).map((x: any) => <option key={x.id} value={x.id}>{x.ref} {x.title}</option>)}</select>
            <input disabled={!write} className="grow" placeholder="Note (how they overlap)" value={f.relation_note ?? ""} onChange={set("relation_note")} />
          </>}
        </div>
      </section>
      <section className="card">
        <div className="h3">2. Summary</div>
        <textarea disabled={!write} rows={4} value={f.summary ?? ""} onChange={set("summary")} placeholder="What happened, the basis of the claim and the outcome sought." />
        {f.summary && <div className="preview"><CitedText text={f.summary} evidence={c.evidence} reports={c.reports} /></div>}
      </section>
      <section className="card">
        <div className="h3">3. Detail</div>
        <textarea disabled={!write} rows={10} value={f.detail ?? ""} onChange={set("detail")} placeholder="Facts, chronology, basis and reasoning, citing evidence as [EV-001]." />
        {f.detail && <div className="preview"><CitedText text={f.detail} evidence={c.evidence} reports={c.reports} /></div>}
      </section>
      <section className="card">
        <div className="h3">4. Attached Evidence</div>
        <table className="tbl compact">
          <thead><tr><th>Evidence</th><th>Point it supports</th><th>Relation</th></tr></thead>
          <tbody>{f.attached_evidence.map((a: any, i: number) => {
            const e = c.evidence.find((x: any) => x.ref === a.ref);
            return <tr key={i}><td>{e ? <Citation e={e} /> : a.ref}</td><td>{a.point}</td><td><span className={`rel ${a.relation}`}>{a.relation}</span></td></tr>;
          })}
          {!f.attached_evidence.length && <tr><td colSpan={3} className="muted small">Populated by the draft step from the approved evidence.</td></tr>}</tbody>
        </table>
      </section>
      {write && <div className="row gap sticky-actions"><button className="secondary" onClick={save}>Save changes</button><button onClick={approve}>Approve claim</button>{msg && <span className="small">{msg}</span>}</div>}
    </div>
  );
}

function AiFlow({ c, onChange, goClaim }: { c: any; onChange: () => void; goClaim: () => void }) {
  const { kase } = useCase();
  const write = canWrite(kase.role);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const s = c.summary_run?.output;
  const [conf, setConf] = useState<any>(null);
  useEffect(() => {
    const prev = c.confirm_run?.output;
    setConf({
      summary: prev?.summary ?? s?.proposed_position ?? "",
      principal: prev?.principal ?? "",
      alternatives: prev?.alternatives?.join("\n") ?? "",
      note_ids: prev?.note_ids ?? c.notes.filter((n: any) => n.status !== "set_aside").map((n: any) => n.id),
      evidence_ids: prev?.evidence_ids ?? c.evidence.map((e: any) => e.id),
      report_ids: prev?.report_ids ?? c.reports.map((r: any) => r.id),
      amount_report_id: prev?.amount_report_id ?? c.amount_report_id ?? (c.reports.find((r: any) => r.ref === s?.proposed_calculation?.report_ref)?.id ?? ""),
      amount_result_key: prev?.amount_result_key ?? c.amount_result_key ?? s?.proposed_calculation?.result_key ?? "result",
    });
  }, [c]);
  const go = async (stage: string, body?: any) => {
    setBusy(stage); setErr("");
    try { await api(`/claims/${c.id}/${stage}`, { method: "POST", body }); onChange(); } catch (e: any) { setErr(e.message); }
    setBusy("");
  };
  const toggle = (k: string, id: number) => setConf({ ...conf, [k]: conf[k].includes(id) ? conf[k].filter((x: number) => x !== id) : [...conf[k], id] });
  if (!conf) return null;
  const rep = c.reports.find((r: any) => r.id === Number(conf.amount_report_id));
  const d = c.draft_run;
  return (
    <div className="flow">
      {err && <div className="error">{err}</div>}
      <section className="card">
        <div className="row between"><div className="h3">Step 1 · Summarise</div>{write && <button disabled={!!busy} onClick={() => go("summarise")}>{busy === "summarise" ? "Reading notes and evidence…" : s ? "Summarise again" : "Generate notes-and-evidence summary"}</button>}</div>
        <div className="small muted">Reads the strategy notes tagged to {c.ref} (and whole-dispute notes) and the evidence linked to it.</div>
        {s && <>
          <div className="small muted mt">Generated {c.summary_run.created_at} by {c.summary_run.engine}</div>
          <div className="h4">Proposed position</div><CitedText text={s.proposed_position} evidence={c.evidence} reports={c.reports} />
          <div className="grid2">
            <div><div className="h4">Supporting evidence</div><ul>{s.supporting.map((x: any, i: number) => <li key={i}><b>{x.ref}</b> {x.point}</li>)}</ul></div>
            <div><div className="h4">Conflicting evidence</div><ul>{s.conflicting.map((x: any, i: number) => <li key={i}><b>{x.ref}</b> {x.point}</li>)}</ul>{!s.conflicting.length && <div className="muted small">None identified.</div>}</div>
            <div><div className="h4">Possible counterarguments</div><ul>{s.counterarguments.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div>
            <div><div className="h4">Gaps</div><ul>{s.gaps.map((x: string, i: number) => <li key={i} className="warn-text">{x}</li>)}</ul>{!s.gaps.length && <div className="muted small">None identified.</div>}</div>
          </div>
          <div className="h4">Proposed calculation or remedy</div>
          <div>{s.proposed_calculation.amount != null && <b>{money(s.proposed_calculation.amount)} </b>}{s.proposed_calculation.report_ref && <span className="small">({s.proposed_calculation.report_ref}: {s.proposed_calculation.result_key}) </span>}{s.proposed_calculation.explanation} {s.proposed_calculation.remedy}</div>
        </>}
      </section>

      <section className={`card ${s ? "" : "disabled"}`}>
        <div className="h3">Step 2 · Confirm</div>
        <div className="small muted">Edit the summary, choose the principal and any alternative argument, and approve the exact notes, evidence and report versions the draft may use.</div>
        {c.changes_since_confirm.length > 0 && <div className="notice small"><Alert /> Since your last confirmation: {c.changes_since_confirm.join(" ")}</div>}
        <label className="block">Confirmed summary<textarea disabled={!write} rows={4} value={conf.summary} onChange={(e) => setConf({ ...conf, summary: e.target.value })} /></label>
        <label className="block">Principal argument<textarea disabled={!write} rows={2} value={conf.principal} onChange={(e) => setConf({ ...conf, principal: e.target.value })} /></label>
        <div className="row gap wrap small">{c.notes.filter((n: any) => n.note_type === "argument").map((n: any) => <button key={n.id} type="button" className="link" onClick={() => setConf({ ...conf, principal: n.body })}>Use note: {n.title}</button>)}</div>
        <label className="block">Alternative arguments to include (one per line)<textarea disabled={!write} rows={2} value={conf.alternatives} onChange={(e) => setConf({ ...conf, alternatives: e.target.value })} /></label>
        <div className="grid3">
          <fieldset><legend>Strategy notes</legend>{c.notes.map((n: any) => <label key={n.id} className="chk"><input type="checkbox" disabled={!write} checked={conf.note_ids.includes(n.id)} onChange={() => toggle("note_ids", n.id)} /> {n.title} <span className="muted">v{n.version_no}</span></label>)}</fieldset>
          <fieldset><legend>Evidence items</legend>{c.evidence.map((e: any) => <label key={e.id} className="chk" title={e.extract}><input type="checkbox" disabled={!write} checked={conf.evidence_ids.includes(e.id)} onChange={() => toggle("evidence_ids", e.id)} /> <b>{e.ref}</b> <span className="muted">{e.citation.replace(/^EV-\d+: /, "").slice(0, 70)}</span></label>)}</fieldset>
          <fieldset><legend>Financial report versions</legend>{c.reports.map((r: any) => <label key={r.id} className="chk"><input type="checkbox" disabled={!write} checked={conf.report_ids.includes(r.id)} onChange={() => toggle("report_ids", r.id)} /> {r.ref} <span className="muted">{money(r.result)}</span>{r.newer_version_available && <span className="warn-text"> (newer: {r.latest_ref})</span>}</label>)}
            {c.reports.length > 0 && <label className="block small">Amount from <select disabled={!write} value={conf.amount_report_id} onChange={(e) => setConf({ ...conf, amount_report_id: e.target.value })}><option value="">none</option>{c.reports.map((r: any) => <option key={r.id} value={r.id}>{r.ref}</option>)}</select>
              {rep && <select disabled={!write} value={conf.amount_result_key} onChange={(e) => setConf({ ...conf, amount_result_key: e.target.value })}>{rep.snapshot.calculation.map((l: any) => <option key={l.key} value={l.key}>{l.key}: {money(l.value)}</option>)}</select>}</label>}
          </fieldset>
        </div>
        {write && <button className="mt" disabled={!s || !!busy} onClick={() => go("confirm", { ...conf, alternatives: conf.alternatives.split("\n").map((x: string) => x.trim()).filter(Boolean), amount_report_id: conf.amount_report_id ? Number(conf.amount_report_id) : null })}>Confirm inputs</button>}
        {c.confirm_run && <span className="small muted"> Last confirmed {c.confirm_run.created_at}: {c.confirm_run.output.evidence.length} evidence, {c.confirm_run.output.notes.length} notes, {c.confirm_run.output.reports.length} reports.</span>}
      </section>

      <section className={`card ${c.confirm_run ? "" : "disabled"}`}>
        <div className="row between"><div className="h3">Step 3 · Draft</div>{write && <button disabled={!c.confirm_run || !!busy} onClick={() => go("draft")}>{busy === "draft" ? "Drafting…" : d ? "Redraft from confirmed inputs" : "Draft the four sections"}</button>}</div>
        <div className="small muted">Writes Claim Amount, Summary, Detail and Attached Evidence within the confirmed strategy and evidence only. Factual statements are cited; disputed statements are attributed; unsupported points are flagged as gaps.</div>
        {d && <>
          <div className="small muted mt">Drafted {d.created_at} by {d.engine}</div>
          {d.output.gaps.length > 0 && <div className="notice small"><b>Gaps flagged:</b><ul>{d.output.gaps.map((g: string, i: number) => <li key={i}>{g}</li>)}</ul></div>}
          <div className="row gap"><button className="secondary" onClick={goClaim}>Step 4 · Review, edit and approve</button></div>
        </>}
      </section>
    </div>
  );
}
