import React, { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useLoad, useCase, canWrite } from "../shared";

const STATUS: Record<string, string> = { working: "Working idea", approved: "Approved for drafting", set_aside: "Set aside" };
const TYPES: Record<string, string> = { argument: "Argument", counterargument: "Counterargument", question: "Question", note: "Working note" };

export function Strategy() {
  const { kase, reload: reloadCase } = useCase();
  const [f, setF] = useState({ status: "", claim: "" });
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(f).filter(([, v]) => v))).toString();
  const [notes, reload] = useLoad<any[]>(() => api(`/cases/${kase.id}/notes?${qs}`), [kase.id, qs]);
  const [evidence] = useLoad<any[]>(() => api(`/cases/${kase.id}/evidence`), [kase.id]);
  const [editing, setEditing] = useState<any | null>(null);
  const write = canWrite(kase.role);
  return (
    <div className="pad">
      <h1>Strategy &amp; Ideas</h1>
      <p className="muted">Working notes, arguments, counterarguments and questions. Notes stay in the case workspace and are never exported in the dispute pack.</p>
      <div className="filters">
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Any status</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select value={f.claim} onChange={(e) => setF({ ...f, claim: e.target.value })}><option value="">Any claim</option>{kase.claims.map((c: any) => <option key={c.id} value={c.id}>{c.ref} {c.title}</option>)}</select>
        {write && <button onClick={() => setEditing({ title: "", body: "", note_type: "argument", status: "working", whole_dispute: false, claim_ids: [], evidence_ids: [] })}>+ New note</button>}
      </div>
      {editing && <NoteForm note={editing} evidence={evidence || []} onDone={() => { setEditing(null); reload(); reloadCase(); }} />}
      <div className="evgrid">
        {notes?.map((n) => (
          <div key={n.id} className={`card note ${n.status}`}>
            <div className="row between"><b>{n.title}</b><span className={`badge ${n.status}`}>{STATUS[n.status]}</span></div>
            <div className="small muted">{TYPES[n.note_type]} · v{n.version_no} · {n.whole_dispute ? "Whole dispute" : n.claims.map((c: any) => <Link key={c.id} to={`/cases/${kase.id}/claims/${c.id}`}>{c.ref} </Link>)}</div>
            <p className="prewrap">{n.body}</p>
            {n.evidence.length > 0 && <div className="small">Evidence: {n.evidence.map((e: any) => <span key={e.id} className="evtag">{e.ref}</span>)}</div>}
            {write && (
              <div className="row gap mt small">
                <button className="link" onClick={() => setEditing({ ...n, claim_ids: n.claims.map((c: any) => c.id), evidence_ids: n.evidence.map((e: any) => e.id) })}>Edit</button>
                {Object.entries(STATUS).filter(([k]) => k !== n.status).map(([k, v]) => (
                  <button key={k} className="link" onClick={async () => { await api(`/notes/${n.id}`, { method: "PATCH", body: { status: k } }); reload(); }}>Mark {v.toLowerCase()}</button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function NoteForm({ note, evidence, onDone }: { note: any; evidence: any[]; onDone: () => void }) {
  const { kase } = useCase();
  const [n, setN] = useState(note);
  const toggle = (k: "claim_ids" | "evidence_ids", id: number) => setN({ ...n, [k]: n[k].includes(id) ? n[k].filter((x: number) => x !== id) : [...n[k], id] });
  return (
    <form className="card mt" onSubmit={async (e) => {
      e.preventDefault();
      const body = { title: n.title, body: n.body, note_type: n.note_type, status: n.status, whole_dispute: !!n.whole_dispute, claim_ids: n.claim_ids, evidence_ids: n.evidence_ids };
      if (n.id) await api(`/notes/${n.id}`, { method: "PATCH", body }); else await api(`/cases/${kase.id}/notes`, { body });
      onDone();
    }}>
      <div className="row gap">
        <input className="grow" placeholder="Title" value={n.title} onChange={(e) => setN({ ...n, title: e.target.value })} required />
        <select value={n.note_type} onChange={(e) => setN({ ...n, note_type: e.target.value })}>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select value={n.status} onChange={(e) => setN({ ...n, status: e.target.value })}>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </div>
      <textarea rows={5} className="mt" value={n.body} onChange={(e) => setN({ ...n, body: e.target.value })} placeholder="Note" />
      <div className="row gap wrap mt">
        <b>Tag to:</b>
        <label><input type="checkbox" checked={!!n.whole_dispute} onChange={(e) => setN({ ...n, whole_dispute: e.target.checked })} /> Whole dispute</label>
        {kase.claims.map((c: any) => <label key={c.id}><input type="checkbox" checked={n.claim_ids.includes(c.id)} onChange={() => toggle("claim_ids", c.id)} /> {c.ref} {c.title}</label>)}
      </div>
      <div className="row gap wrap mt">
        <b>Link evidence:</b>
        {evidence.map((e) => <label key={e.id} title={e.extract}><input type="checkbox" checked={n.evidence_ids.includes(e.id)} onChange={() => toggle("evidence_ids", e.id)} /> {e.ref}</label>)}
      </div>
      <div className="row gap mt"><button>Save note</button><button type="button" className="secondary" onClick={onDone}>Cancel</button></div>
    </form>
  );
}
