import React, { useState } from "react";
import { Link } from "react-router-dom";
import { api, fileUrl, money } from "../api";
import { useLoad, useCase, canWrite } from "../shared";
import { Download } from "../icons";

export function Packs() {
  const { kase, reload: reloadCase } = useCase();
  const [packs, reload] = useLoad<any[]>(() => api(`/cases/${kase.id}/packs`), [kase.id]);
  const [claims] = useLoad<any[]>(() => api(`/cases/${kase.id}/claims`), [kase.id]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const approved = claims?.filter((c) => c.status === "approved") || [];
  const pending = claims?.filter((c) => c.status !== "approved") || [];
  const issue = async () => {
    setBusy(true); setErr("");
    try { await api(`/cases/${kase.id}/packs`, { method: "POST" }); reload(); reloadCase(); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <div className="pad narrow">
      <h1>Dispute pack</h1>
      <p className="muted">Assembled in this order: cover and executive summary, claim schedule, detailed claims (four sections each), evidence index and exhibits, and a traceability appendix. Only approved claim versions and the evidence they cite are exported; strategy notes stay in the workspace. Each issue is saved as a dated version.</p>
      <div className="card">
        <div className="h3">Will include</div>
        {approved.map((c) => <div key={c.id}><Link to={`/cases/${kase.id}/claims/${c.id}`}>{c.ref} {c.title}</Link> <span className="muted small">approved v{c.approved_version} · {c.amount != null ? money(c.amount) : "non-financial"}{c.relation_type !== "independent" ? ` · ${c.relation_type} (not added to total)` : ""}</span></div>)}
        {!approved.length && <div className="empty">No approved claims yet. Approve a claim in the Claim Builder first.</div>}
        {pending.length > 0 && <div className="small muted mt">Not included (not approved): {pending.map((c) => c.ref).join(", ")}</div>}
        {canWrite(kase.role) && <button className="mt" disabled={busy || !approved.length} onClick={issue}>{busy ? "Generating Word and PDF…" : "Generate and issue pack"}</button>}
        {err && <div className="error">{err}</div>}
      </div>
      <div className="h3 mt">Issued versions</div>
      <table className="tbl">
        <thead><tr><th>Version</th><th>Issued</th><th>By</th><th>Files</th></tr></thead>
        <tbody>{packs?.map((p) => (
          <tr key={p.id}><td>{p.title}</td><td>{p.issued_at}</td><td>{p.issued_by}</td>
            <td className="row gap"><a href={fileUrl(`/packs/${p.id}/docx`)}><Download size={14} /> Word (review)</a><a href={fileUrl(`/packs/${p.id}/pdf`)}><Download size={14} /> PDF (issue)</a><a href={fileUrl(`/packs/${p.id}/manifest`)} target="_blank">Manifest</a></td></tr>
        ))}
        {packs && !packs.length && <tr><td colSpan={4} className="muted">Nothing issued yet.</td></tr>}</tbody>
      </table>
    </div>
  );
}
