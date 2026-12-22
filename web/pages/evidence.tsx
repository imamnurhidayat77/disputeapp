import { areaTile } from "../areas";
import { SearchInput, SkeletonCards } from "../ui";
import React, { useState } from "react";
import { Link } from "react-router-dom";
import { api, LIBS } from "../api";
import { useLoad, useCase, PageHead, ErrorBox } from "../shared";
import { EvidenceCard } from "./library";
import { X, Plus } from "../icons";

export type LinkDraft = { claim_id: number; point: string; relation: "supports" | "contradicts" | "context" };

/** Edit links from one evidence item to one or more claims: each link records the point and the relation. */
export function LinkEditor({ claims, links, onChange }: { claims: any[]; links: LinkDraft[]; onChange: (l: LinkDraft[]) => void }) {
  const { kase } = useCase();
  const upd = (i: number, k: keyof LinkDraft, v: any) => onChange(links.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  if (!claims.length) return <div className="muted small">No claims yet. <Link to={`/cases/${kase.id}/claims`}>Create claims</Link> to link evidence to them.</div>;
  return (
    <div className="linked">
      {links.map((l, i) => (
        <div key={i} className="linkrow">
          <select aria-label="Claim" value={l.claim_id} onChange={(e) => upd(i, "claim_id", Number(e.target.value))}>
            <option value={0}>Choose a claim…</option>
            {claims.map((c) => <option key={c.id} value={c.id}>{c.ref} {c.title}</option>)}
          </select>
          <select aria-label="Relation" value={l.relation} onChange={(e) => upd(i, "relation", e.target.value)}>
            <option value="supports">Supports</option><option value="contradicts">Contradicts</option><option value="context">Gives context to</option>
          </select>
          <input aria-label="Point it addresses" placeholder="Point it addresses (e.g. notice given in time)" value={l.point} onChange={(e) => upd(i, "point", e.target.value)} />
          <button type="button" className="iconbtn sm" aria-label="Remove this claim link" onClick={() => onChange(links.filter((_, j) => j !== i))}><X size={14} /></button>
        </div>
      ))}
      <button type="button" className="link small addbtn" onClick={() => onChange([...links, { claim_id: 0, point: "", relation: "supports" }])}><Plus size={13} />{links.length ? "Add another claim" : "Add a claim link"}</button>
    </div>
  );
}

export function EvidenceRegister() {
  const { kase, version } = useCase();
  const [f, setF] = useState<Record<string, string>>({});
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(f).filter(([, v]) => v))).toString();
  const [rows, reload, loadErr] = useLoad<any[]>(() => api(`/cases/${kase.id}/evidence?${qs}`), [kase.id, qs, version]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const filtered = Object.values(f).some(Boolean);
  return (
    <div className="pad">
      <PageHead icon={areaTile("evidence")} title="Evidence register" lead="Evidence is the exact sentence, table row or figure that proves a point. You mark it in a document, and it keeps a note of where it came from. One piece of evidence can help several claims." />
      <div className="filters">
        <SearchInput className="grow" placeholder="Search extracts and explanations" label="Search evidence" value={f.q || ""} onChange={(q) => setF({ ...f, q })} />
        <select aria-label="Library" value={f.library || ""} onChange={set("library")}>
          <option value="">All libraries</option>
          {Object.entries(LIBS).filter(([k]) => k !== "strategy").map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {kase.claims.length > 0 && <select aria-label="Claim" value={f.claim || ""} onChange={set("claim")}>
          <option value="">Any claim</option>
          {kase.claims.map((c: any) => <option key={c.id} value={c.id}>{c.ref} {c.title}</option>)}
        </select>}
        {filtered && <button className="link" onClick={() => setF({})}>Clear filters</button>}
      </div>
      <ErrorBox msg={loadErr || ""} />
      {rows && (rows.length > 0 || filtered) && <div className="resultcount">{rows.length} {rows.length === 1 ? "item" : "items"}{filtered ? " match the filters" : ""}</div>}
      {!rows && !loadErr && <SkeletonCards count={3} className="sk-stack" />}
      {!!rows?.length && <div className={`evlist${kase.claims.length ? "" : " noclaims"}`}>
        <div className="evlist-head" aria-hidden="true"><span>Source</span><span>What it shows</span>{kase.claims.length > 0 && <span>Claims</span>}</div>
        <ul>{rows.map((e) => <EvidenceCard key={e.id} e={e} onChange={reload} row />)}</ul>
      </div>}
      {rows && !rows.length && (filtered
        ? <div className="empty">No evidence matches these filters. <button className="link" onClick={() => setF({})}>Clear filters</button></div>
        : <div className="empty"><b>No evidence yet.</b><div>Open a document in one of the <Link to={`/cases/${kase.id}/library/correspondence`}>libraries</Link> and select a passage, or extract a result from a <Link to={`/cases/${kase.id}/scenarios`}>financial report</Link>.</div></div>)}
    </div>
  );
}
