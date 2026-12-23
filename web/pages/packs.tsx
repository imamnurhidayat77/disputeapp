import { areaTile } from "../areas";
import { useConfirm } from "../ui";
import React from "react";
import { Link } from "react-router-dom";
import { api, fileUrl, money, label, fmtDateTime } from "../api";
import { useLoad, useCase, canWrite, PageHead, useAction, ErrorBox } from "../shared";
import { useAiOn, PackCheck, ExecSummary } from "../assist";
import { Download, FileText, Check, Alert } from "../icons";

const ORDER = ["Cover and executive summary", "Claim schedule", "Detailed claims (four sections each)", "Evidence index and exhibits", "Traceability appendix"];

export function Packs() {
  const confirm = useConfirm();
  const { kase, reload: reloadCase, version } = useCase();
  const [packs, reload] = useLoad<any[]>(() => api(`/cases/${kase.id}/packs`), [kase.id]);
  const [claims] = useLoad<any[]>(() => api(`/cases/${kase.id}/claims`), [kase.id]);
  const [check] = useLoad<{ blockers: Note[]; warnings: Note[] }>(() => api(`/cases/${kase.id}/pack-check`), [kase.id, version]);
  const { busy, err, run } = useAction();
  const approved = claims?.filter((c) => c.status === "approved") || [];
  const pending = claims?.filter((c) => c.status !== "approved") || [];
  const total = approved.filter((c) => c.relation_type === "independent").reduce((n, c) => n + (c.amount || 0), 0);
  const next = (packs?.[0]?.version_no || 0) + 1;
  const notCounted = totalGaps(approved, claims || []);
  const ai = useAiOn();
  const issue = async () => {
    if (!(await confirm({ title: `Issue dispute pack version ${next}?`, body: `It will include ${approved.length} approved ${approved.length === 1 ? "claim" : "claims"}. A Word file for review and a PDF for issue are generated and kept as a dated version.${check?.warnings.length ? ` ${check.warnings.length} source ${check.warnings.length === 1 ? "change is" : "changes are"} listed on this page: the pack uses the versions you approved.` : ""}`, confirmLabel: `Issue version ${next}` }))) return;
    run(async () => { await api(`/cases/${kase.id}/packs`, { method: "POST" }); reload(); reloadCase(); });
  };
  return (
    <div className="pad">
      <PageHead icon={areaTile("packs")} title="Dispute pack" lead="The finished document you send: your approved claims and the evidence behind them, as a Word file to check and a PDF to send. Your private notes are never included. Every pack you issue is kept." />
      <div className="grid2 top">
        <div className="card">
          <div className="h3">Next pack: version {next}</div>
          {claims && approved.length > 0 && <>
            <ul className="plain checklist">
              {approved.map((c) => <li key={c.id}><Check size={14} className="okc" /><span><Link to={`/cases/${kase.id}/claims/${c.id}`}>{c.ref} {c.title}</Link> <span className="muted small">approved v{c.approved_version} · {c.amount != null ? money(c.amount) : c.remedy_type === "non_financial" ? "non-financial" : "no amount yet"}{c.relation_type !== "independent" ? ` · ${label(c.relation_type).toLowerCase()}, not added to total` : ""}</span></span></li>)}
            </ul>
            <div className="packtotal"><span className="muted small">Total claimed</span>{total > 0 ? <b>{money(total)}</b> : <span className="small muted">{notCounted.length ? "Nothing added up yet." : "Nothing to add up: the approved claims are not about money."}</span>}</div>
            {notCounted.length > 0 && <ul className="plain small muted packtotal-why" aria-label="Why some amounts are not in the total">{notCounted.map((t) => <li key={t}>{t}</li>)}</ul>}
          </>}
          {claims && !approved.length && <div className="empty small">No approved claims yet. Approve at least one claim in <Link to={`/cases/${kase.id}/claims`}>Claims</Link> to issue a pack.</div>}
          {ai && approved.length > 0 && <PackCheck caseId={kase.id} claims={claims!} />}
          {pending.length > 0 && <div className="notice small">Not included because they are not approved: {pending.map((c, i) => <React.Fragment key={c.id}>{i ? ", " : ""}<Link to={`/cases/${kase.id}/claims/${c.id}`}>{c.ref}</Link></React.Fragment>)}</div>}
          {approved.length > 0 && check && check.blockers.length > 0 && <div className="notice small"><b><Alert size={15} /> Fix {check.blockers.length === 1 ? "this" : "these"} before you issue the pack</b>
            <NoteList notes={check.blockers} caseId={kase.id} /></div>}
          {approved.length > 0 && check && check.warnings.length > 0 && <details className="disclosure small mt"><summary>Changed since approval ({check.warnings.length})</summary>
            <p className="muted">You can still issue: the pack uses the versions you approved. Approve a claim again if it should use the newer material.</p>
            <NoteList notes={check.warnings} caseId={kase.id} /></details>}
          {canWrite(kase.role) && <button className="mt" disabled={busy || !approved.length || !check || check.blockers.length > 0} onClick={issue}>{busy ? "Generating Word and PDF…" : `Issue pack version ${next}`}</button>}
          <ErrorBox msg={err} />
        </div>
        <div className="card">
          <div className="h3">What goes in, in this order</div>
          <ol className="steps">{ORDER.map((x) => <li key={x}>{x}</li>)}</ol>
        </div>
      </div>
      {claims && approved.length > 0 && <ExecSummary kase={kase} ai={ai && canWrite(kase.role)} write={canWrite(kase.role)} onSaved={reloadCase} />}
      <div className="h3 mt">Issued versions</div>
      {packs && !packs.length ? <div className="empty">Nothing issued yet.</div> : (
        <table className="tbl">
          <thead><tr><th>Version</th><th>Issued</th><th>By</th><th>Files</th></tr></thead>
          <tbody>{packs?.map((p) => (
            <tr key={p.id}>
              <td className="strong">v{p.version_no}</td><td className="nowrap">{fmtDateTime(p.issued_at)}</td><td>{p.issued_by}</td>
              <td><div className="row gap wrap">
                <a className="btn secondary sm" href={fileUrl(`/packs/${p.id}/docx`)}><Download size={14} />Word</a>
                <a className="btn secondary sm" href={fileUrl(`/packs/${p.id}/pdf`)}><Download size={14} />PDF</a>
                <a className="btn ghost sm" href={fileUrl(`/packs/${p.id}/manifest`)} target="_blank" rel="noreferrer"><FileText size={14} />Manifest</a>
              </div></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}

type Note = { claim_id: number | null; ref: string; message: string };
const NoteList = ({ notes, caseId }: { notes: Note[]; caseId: number }) => (
  <ul>{notes.map((n, i) => <li key={i}>{n.claim_id ? <Link to={`/cases/${caseId}/claims/${n.claim_id}`}>{n.ref}</Link> : <b>{n.ref}</b>}: {n.message}</li>)}</ul>
);

/** Why approved claims are left out of the total, one line per real cause. */
function totalGaps(approved: any[], all: any[]): string[] {
  const out: string[] = [];
  const noAmount = approved.filter((c) => c.remedy_type !== "non_financial" && c.amount == null).map((c) => c.ref);
  if (noAmount.length) out.push(`${noAmount.join(", ")} ${noAmount.length === 1 ? "is a money claim with" : "are money claims with"} no amount yet, so ${noAmount.length === 1 ? "it adds" : "they add"} $0.00. Enter the amount and approve again.`);
  for (const c of approved.filter((c) => c.relation_type !== "independent" && c.amount != null)) {
    const rel = all.find((x) => x.id === c.relation_claim_id);
    const how = c.relation_type === "alternative" ? "is a fallback to" : "overlaps";
    out.push(`${c.ref} ${how} ${rel?.ref ?? "another claim"}, so its ${money(c.amount)} is not added${rel && rel.status !== "approved" ? ` (${rel.ref} is not approved yet, so neither is counted)` : ""}.`);
  }
  return out;
}
