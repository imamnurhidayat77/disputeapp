import { areaTile } from "../areas";
import { useConfirm, SkeletonLines, SkeletonCards } from "../ui";
import React, { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, fmtDateTime } from "../api";
import { useLoad, useCase, canWrite, PageHead, useAction, ErrorBox, useUnsaved } from "../shared";
import { useAiOn, NotesAi } from "../assist";
import { Plus, ArrowLeft } from "../icons";

const STATUS: Record<string, string> = { working: "Working idea", approved: "Approved for drafting", set_aside: "Set aside" };
const TYPES: Record<string, string> = { argument: "Argument", counterargument: "Counterargument", question: "Question", note: "Working note" };
const blank = { title: "", body: "", note_type: "argument", status: "working", whole_dispute: false, claim_ids: [] as number[], evidence_ids: [] as number[] };

export function Strategy() {
  const confirm = useConfirm();
  const { kase, reload: reloadCase } = useCase();
  const [f, setF] = useState({ status: "", claim: "" });
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(f).filter(([, v]) => v))).toString();
  const [notes, reload, loadErr] = useLoad<any[]>(() => api(`/cases/${kase.id}/notes?${qs}`), [kase.id, qs]);
  const { err, run } = useAction();
  const write = canWrite(kase.role);
  const ai = useAiOn() && ["contracts", "correspondence", "reports", "legal"].some((l) => kase.counts[l]);
  const [suggesting, setSuggesting] = useState(false);
  const filtered = !!(f.status || f.claim);
  const setStatus = (n: any, k: string) => run(async () => { await api(`/notes/${n.id}`, { method: "PATCH", body: { status: k } }); reload(); });
  return (
    <div className="pad">
      <PageHead icon={areaTile("strategy")} title="Strategy & Ideas" lead="Your thinking: arguments, what the other side may say, open questions. Only your team sees these; they never go into the dispute pack. Mark a note approved for drafting so the AI uses it.">
        {write && <span className="row gap">{ai && <button className="secondary" onClick={() => setSuggesting(true)}>Suggest ideas with AI</button>}<Link className="btn" to={`/cases/${kase.id}/strategy/new`}><Plus size={15} />New note</Link></span>}
      </PageHead>
      {suggesting && <NotesAi caseId={kase.id} onClose={() => setSuggesting(false)} onDone={() => { setSuggesting(false); reload(); reloadCase(); }} />}
      <div className="filters">
        <select aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Any status</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        {kase.claims.length > 0 && <select aria-label="Claim" value={f.claim} onChange={(e) => setF({ ...f, claim: e.target.value })}><option value="">Any claim</option>{kase.claims.map((c: any) => <option key={c.id} value={c.id}>{c.ref} {c.title}</option>)}</select>}
        {filtered && <button className="link" onClick={() => setF({ status: "", claim: "" })}>Clear filters</button>}
      </div>
      <ErrorBox msg={err || loadErr || ""} />
      {!notes && !loadErr && <SkeletonCards count={4} />}
      <div className="evgrid">
        {notes?.map((n) => (
          <div key={n.id} className={`card note ${n.status}`}>
            <div className="row between gap"><span className="h3 nomb">{n.title}</span><span className={`badge ${n.status}`}>{STATUS[n.status]}</span></div>
            <div className="small muted">
              {TYPES[n.note_type]} · version {n.version_no} · {n.whole_dispute ? "Whole dispute" : n.claims.length ? n.claims.map((c: any, i: number) => <React.Fragment key={c.id}>{i ? ", " : ""}<Link to={`/cases/${kase.id}/claims/${c.id}`}>{c.ref}</Link></React.Fragment>) : "Not tagged to a claim"}
              {n.updated_at && <> · updated {fmtDateTime(n.updated_at)}</>}
            </div>
            {n.body && <p className="prewrap notebody">{n.body}</p>}
            {n.evidence.length > 0 && <div className="small">Evidence: {n.evidence.map((e: any) => <span key={e.id} className="evtag">{e.ref}</span>)}</div>}
            {write && (
              <div className="row gap mt small cardactions">
                <Link className="link" to={`/cases/${kase.id}/strategy/${n.id}/edit`}>Edit</Link>
                {Object.entries(STATUS).filter(([k]) => k !== n.status).map(([k, v]) => (
                  <button key={k} className="link" onClick={() => setStatus(n, k)}>{k === "working" ? "Move back to working" : `Mark ${v.toLowerCase()}`}</button>
                ))}
                <button className="link danger push" onClick={async () => { if (await confirm({ title: "Delete this note?", body: `"${n.title}" and all its versions will be deleted. This cannot be undone.`, confirmLabel: "Delete note", tone: "danger" })) run(async () => { await api(`/notes/${n.id}`, { method: "DELETE" }); reload(); reloadCase(); }); }}>Delete</button>
              </div>
            )}
          </div>
        ))}
      </div>
      {notes && !notes.length && (filtered
        ? <div className="empty">No notes match these filters.</div>
        : <div className="empty"><b>No strategy notes yet.</b><div>Record your arguments, the other side's likely counterarguments and open questions, and tag them to claims.</div></div>)}
    </div>
  );
}

/** New or edited strategy note: a full page, because it has many fields and checklists. */
export function NotePage() {
  const { kase, reload: reloadCase } = useCase();
  const { noteId } = useParams();
  const nav = useNavigate();
  const [notes] = useLoad<any[]>(() => (noteId ? api(`/cases/${kase.id}/notes`) : Promise.resolve([])), [kase.id, noteId]);
  const [evidence] = useLoad<any[]>(() => api(`/cases/${kase.id}/evidence`), [kase.id]);
  const back = `/cases/${kase.id}/strategy`;
  const found = noteId ? notes?.find((n) => String(n.id) === noteId) : null;
  const note = noteId ? found && { ...found, claim_ids: found.claims.map((c: any) => c.id), evidence_ids: found.evidence.map((e: any) => e.id) } : { ...blank };
  return (
    <div className="pad">
      <Link to={back} className="backlink"><ArrowLeft size={14} />Strategy &amp; Ideas</Link>
      <PageHead icon={areaTile("strategy")} title={noteId ? "Edit note" : "New note"} lead={noteId && found ? `Saving creates version ${found.version_no + 1}; approved claim drafts keep citing the version they used.` : "Notes are private to the case team and never exported in the dispute pack."} />
      {noteId && notes && !found && <div className="error">This note no longer exists.</div>}
      {(!evidence || (noteId && !notes)) && <SkeletonLines lines={6} />}
      {note && evidence && <NoteForm note={note} evidence={evidence} onDone={(changed) => { if (changed) reloadCase(); nav(back); }} />}
    </div>
  );
}

function NoteForm({ note, evidence, onDone }: { note: any; evidence: any[]; onDone: (changed: boolean) => void }) {
  const { kase } = useCase();
  const [n, setN] = useState(note);
  const [start] = useState(n);   // every edit makes a new object
  const saved = useUnsaved(n !== start);
  const { busy, err, run } = useAction();
  const toggle = (k: "claim_ids" | "evidence_ids", id: number) => setN({ ...n, [k]: n[k].includes(id) ? n[k].filter((x: number) => x !== id) : [...n[k], id] });
  return (
    <form className="card formcard" onSubmit={async (e) => {
      e.preventDefault();
      const body = { title: n.title, body: n.body, note_type: n.note_type, status: n.status, whole_dispute: !!n.whole_dispute, claim_ids: n.claim_ids, evidence_ids: n.evidence_ids };
      if (await run(() => (n.id ? api(`/notes/${n.id}`, { method: "PATCH", body }) : api(`/cases/${kase.id}/notes`, { body })))) { saved(); onDone(true); }
    }}>
      <ErrorBox msg={err} />
      <label className="block">Title<input required autoFocus value={n.title} onChange={(e) => setN({ ...n, title: e.target.value })} /></label>
      <div className="grid2">
        <label className="block">Type<select value={n.note_type} onChange={(e) => setN({ ...n, note_type: e.target.value })}>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="block">Status<select value={n.status} onChange={(e) => setN({ ...n, status: e.target.value })}>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      <label className="block">Note<textarea rows={6} value={n.body} onChange={(e) => setN({ ...n, body: e.target.value })} /></label>
      <fieldset className="mt">
        <legend>Applies to</legend>
        <label className="chk"><input type="checkbox" checked={!!n.whole_dispute} onChange={(e) => setN({ ...n, whole_dispute: e.target.checked })} /> The whole dispute</label>
        {kase.claims.map((c: any) => <label key={c.id} className="chk"><input type="checkbox" checked={n.claim_ids.includes(c.id)} onChange={() => toggle("claim_ids", c.id)} /> {c.ref} {c.title}</label>)}
        {!kase.claims.length && <div className="muted small">No claims yet. You can tag this note once claims exist.</div>}
      </fieldset>
      <fieldset className="mt">
        <legend>Evidence it relies on</legend>
        {evidence.length ? <div className="chkgrid">{evidence.map((e) => <label key={e.id} className="chk" title={e.extract}><input type="checkbox" checked={n.evidence_ids.includes(e.id)} onChange={() => toggle("evidence_ids", e.id)} /> <b>{e.ref}</b> <span className="muted trunc">{e.citation.replace(/^EV-\d+: /, "")}</span></label>)}</div>
          : <div className="muted small">No evidence extracted yet.</div>}
      </fieldset>
      <div className="row gap mt"><button disabled={busy}>{busy ? "Saving…" : "Save note"}</button><button type="button" className="secondary" onClick={() => onDone(false)}>Cancel</button></div>
    </form>
  );
}
