import React, { useState } from "react";
import { Link } from "react-router-dom";
import { api, LIBS } from "../api";
import { useLoad, useCase } from "../shared";
import { EvidenceCard } from "./library";
import { X } from "../icons";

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
          <select value={l.claim_id} onChange={(e) => upd(i, "claim_id", Number(e.target.value))}>
            <option value={0}>Choose claim…</option>
            {claims.map((c) => <option key={c.id} value={c.id}>{c.ref} {c.title}</option>)}
          </select>
          <select value={l.relation} onChange={(e) => upd(i, "relation", e.target.value)}>
            <option value="supports">supports</option><option value="contradicts">contradicts</option><option value="context">provides context for</option>
          </select>
          <input placeholder="Specific point it addresses" value={l.point} onChange={(e) => upd(i, "point", e.target.value)} />
          <button className="link danger" aria-label="Remove link" onClick={() => onChange(links.filter((_, j) => j !== i))}><X size={14} /></button>
        </div>
      ))}
      <button className="link small" onClick={() => onChange([...links, { claim_id: 0, point: "", relation: "supports" }])}>+ Add claim link</button>
    </div>
  );
}

export function EvidenceRegister() {
  const { kase } = useCase();
  const [f, setF] = useState<Record<string, string>>({});
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(f).filter(([, v]) => v))).toString();
  const [rows, reload] = useLoad<any[]>(() => api(`/cases/${kase.id}/evidence?${qs}`), [kase.id, qs]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="pad">
      <h1>Evidence register</h1>
      <p className="muted">Each item is stored once with a unique reference, its source version and precise location. Link it to as many claims as needed; the same item is reused, never copied.</p>
      <div className="filters">
        <input placeholder="Search…" value={f.q || ""} onChange={set("q")} />
        <select value={f.library || ""} onChange={set("library")}>
          <option value="">All libraries</option>
          {Object.entries(LIBS).filter(([k]) => k !== "strategy").map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={f.claim || ""} onChange={set("claim")}>
          <option value="">Any claim</option>
          {kase.claims.map((c: any) => <option key={c.id} value={c.id}>{c.ref} {c.title}</option>)}
        </select>
      </div>
      <div className="evgrid">
        {rows?.map((e) => <EvidenceCard key={e.id} e={e} onChange={reload} />)}
        {rows && !rows.length && <div className="muted">No evidence yet. Open a document in a library and select a passage to extract it.</div>}
      </div>
    </div>
  );
}
