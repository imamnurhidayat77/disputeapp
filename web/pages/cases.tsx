import React, { useContext, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, LIBS } from "../api";
import { useLoad, useCase, MeCtx } from "../shared";

export function CaseList() {
  const [cases, reload] = useLoad<any[]>(() => api("/cases"), []);
  const [title, setTitle] = useState("");
  const nav = useNavigate();
  return (
    <div className="pad narrow">
      <h1>Cases</h1>
      <p className="muted">Each dispute has its own workspace, libraries and access permissions. You only see cases you are a member of.</p>
      <div className="cards">
        {cases?.map((c) => (
          <Link key={c.id} to={`/cases/${c.id}`} className="card link">
            <div className="h3">{c.title}</div>
            <div className="muted small">{c.reference} · {c.parties.map((p: any) => p.name).join(" v ")}</div>
            <div className="small">Your role: <b>{c.role}</b></div>
          </Link>
        ))}
        {cases && !cases.length && <div className="muted">No cases yet.</div>}
      </div>
      <form className="row gap" onSubmit={async (e) => { e.preventDefault(); const r = await api("/cases", { body: { title } }); reload(); nav(`/cases/${r.id}`); }}>
        <input placeholder="New case title" value={title} onChange={(e) => setTitle(e.target.value)} required />
        <button>Create case</button>
      </form>
    </div>
  );
}

export function CaseHome() {
  const { kase } = useCase();
  const steps = [
    ["Import an email and a contract", (kase.counts.correspondence || 0) > 0 && (kase.counts.contracts || 0) > 0, "library/correspondence"],
    ["Highlight passages and extract evidence", kase.stats.evidence >= 2, "evidence"],
    ["Link one evidence item to two claims", kase.stats.claims >= 2, "evidence"],
    ["Add a strategy note tagged to a claim", (kase.counts.strategy || 0) > 0, "strategy"],
    ["Run two financial scenarios and save reports", kase.stats.reports >= 2, "scenarios"],
    ["Summarise, confirm, draft and approve a claim", kase.stats.approved > 0, "claims"],
    ["Export the dispute pack (Word + PDF)", kase.stats.packs > 0, "packs"],
  ] as const;
  return (
    <div className="pad">
      <h1>{kase.title}</h1>
      <div className="muted">{kase.reference}</div>
      <p>{kase.description}</p>
      <div className="grid2">
        <div className="card">
          <div className="h3">Parties</div>
          {kase.parties.map((p: any) => <div key={p.name}>{p.name} <span className="muted">({p.role})</span></div>)}
          <div className="h3 mt">Outcome sought</div>
          <div>{kase.outcome_sought || <span className="muted">Not set</span>}</div>
        </div>
        <div className="card">
          <div className="h3">Workflow progress</div>
          <ol className="steps">
            {steps.map(([t, done, to]) => <li key={t} className={done ? "done" : ""}><Link to={`/cases/${kase.id}/${to}`}>{t}</Link></li>)}
          </ol>
        </div>
      </div>
      <div className="h3 mt">Libraries</div>
      <div className="cards">
        {Object.entries(LIBS).map(([k, v]) => (
          <Link key={k} className="card link" to={`/cases/${kase.id}/${k === "strategy" ? "strategy" : `library/${k}`}`}>
            <div className="h3">{v}</div><div className="muted small">{kase.counts[k] || 0} items</div>
          </Link>
        ))}
      </div>
    </div>
  );
}

export function Members() {
  const { kase, reload } = useCase();
  const me = useContext(MeCtx)!;
  const [err, setErr] = useState("");
  const set = async (user_id: number, role: string | null) => {
    try { await api(`/cases/${kase.id}/members`, { method: "PUT", body: { user_id, role } }); setErr(""); reload(); } catch (e: any) { setErr(e.message); }
  };
  const others = me.users.filter((u) => !kase.members.some((m: any) => m.id === u.id));
  return (
    <div className="pad narrow">
      <h1>Access &amp; permissions</h1>
      <p className="muted">Owners manage access. Editors can import, review, extract and draft. Viewers have read-only access. Permissions apply to this case only.</p>
      {err && <div className="error">{err}</div>}
      <table className="tbl">
        <thead><tr><th>Member</th><th>Role</th><th /></tr></thead>
        <tbody>
          {kase.members.map((m: any) => (
            <tr key={m.id}>
              <td>{m.name} <span className="muted small">{m.email}</span></td>
              <td>
                <select disabled={kase.role !== "owner"} value={m.role} onChange={(e) => set(m.id, e.target.value)}>
                  <option value="owner">owner</option><option value="editor">editor</option><option value="viewer">viewer</option>
                </select>
              </td>
              <td>{kase.role === "owner" && <button className="link danger" onClick={() => set(m.id, null)}>Remove</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {kase.role === "owner" && others.length > 0 && (
        <div className="row gap mt">
          {others.map((u) => <button key={u.id} className="secondary" onClick={() => set(u.id, "viewer")}>Add {u.name} as viewer</button>)}
        </div>
      )}
    </div>
  );
}
