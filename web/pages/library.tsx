import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, fileUrl, money, LIBS } from "../api";
import { useLoad, useCase, canWrite } from "../shared";
import { LinkEditor, type LinkDraft } from "./evidence";
import { Star, X, External } from "../icons";

export function Library() {
  const { lib = "correspondence" } = useParams();
  const { kase, reload: reloadCase } = useCase();
  const [f, setF] = useState<Record<string, string>>({});
  const qs = new URLSearchParams({ library: lib, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }).toString();
  const [docs, reload] = useLoad<any[]>(() => api(`/cases/${kase.id}/documents?${qs}`), [kase.id, qs]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? (e.target.checked ? "1" : "") : e.target.value });
  useEffect(() => setF({}), [lib]);
  return (
    <div className="pad">
      <h1>{LIBS[lib]}</h1>
      <div className="filters">
        <input placeholder="Search text…" value={f.q || ""} onChange={set("q")} />
        <label>From <input type="date" value={f.from || ""} onChange={set("from")} /></label>
        <label>To <input type="date" value={f.to || ""} onChange={set("to")} /></label>
        <input placeholder="Party" value={f.party || ""} onChange={set("party")} />
        <select value={f.status || ""} onChange={set("status")}>
          <option value="">Any review status</option><option value="unreviewed">Unreviewed</option><option value="in_review">In review</option><option value="reviewed">Reviewed</option>
        </select>
        <select value={f.claim || ""} onChange={set("claim")}>
          <option value="">Any linked claim</option>
          {kase.claims.map((c: any) => <option key={c.id} value={c.id}>{c.ref} {c.title}</option>)}
        </select>
        <label><input type="checkbox" checked={f.important === "1"} onChange={set("important")} /> Important only</label>
      </div>
      <table className="tbl">
        <thead><tr><th><span className="sr">Important</span></th><th>Title</th><th>Date</th><th>{lib === "correspondence" ? "From / to" : "Parties"}</th><th>Version</th><th>Review</th><th>Evidence</th><th>Claims</th></tr></thead>
        <tbody>
          {docs?.map((d) => (
            <tr key={d.id}>
              <td>{d.important ? <Star filled className="star" aria-label="Important" /> : ""}</td>
              <td><Link to={`/cases/${kase.id}/documents/${d.id}`}>{d.parent_id ? <span className="muted">Attachment: </span> : ""}{d.title}</Link> <span className="muted small">{d.kind}</span></td>
              <td>{d.doc_date}</td>
              <td className="small">{lib === "correspondence" ? <>{d.sender}<br /><span className="muted">{d.recipients}</span></> : d.parties.join(", ")}</td>
              <td>{d.version_label}</td>
              <td><span className={`badge ${d.review_status}`}>{d.review_status.replace("_", " ")}</span></td>
              <td>{d.evidence_count || ""}</td>
              <td>{d.claim_refs}</td>
            </tr>
          ))}
          {docs && !docs.length && <tr><td colSpan={8} className="muted">No documents match.</td></tr>}
        </tbody>
      </table>
      {canWrite(kase.role) && <Upload lib={lib} docs={docs || []} onDone={() => { reload(); reloadCase(); }} />}
    </div>
  );
}

function Upload({ lib, docs, onDone }: { lib: string; docs: any[]; onDone: () => void }) {
  const { kase } = useCase();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const hint: Record<string, string> = {
    correspondence: "Emails (.eml, attachments are imported too), letters (PDF) or messages (text).",
    contracts: "Agreements, schedules and amendments (PDF or text). Upload an amendment as a new version of the original.",
    legal: "Legislation, regulations, decisions, rules and guidance (PDF or text).",
    reports: "Reports, meeting records (PDF or text) and photos (images).",
    financial: "Ledgers and transaction lists as CSV with columns date, reference, description, category, amount. Statements and invoices as PDF.",
  };
  return (
    <form className="card mt" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr("");
      const fd = new FormData(e.currentTarget); fd.append("library", lib);
      try { await api(`/cases/${kase.id}/documents`, { body: fd }); (e.target as HTMLFormElement).reset(); onDone(); } catch (x: any) { setErr(x.message); }
      setBusy(false);
    }}>
      <div className="h3">Import into {LIBS[lib]}</div>
      <div className="muted small">{hint[lib]}</div>
      <div className="row gap wrap mt">
        <input type="file" name="files" multiple required />
        <input name="title" placeholder="Title (optional)" />
        <input name="doc_date" type="date" title="Document date" />
        <input name="parties" placeholder="Parties (comma separated)" />
        <select name="version_of" defaultValue="">
          <option value="">New document</option>
          {docs.map((d) => <option key={d.id} value={d.id}>New version of: {d.title}</option>)}
        </select>
        <input name="version_label" placeholder="Version label (e.g. Amendment 1)" />
        <button disabled={busy}>{busy ? "Importing…" : "Import"}</button>
      </div>
      {err && <div className="error">{err}</div>}
    </form>
  );
}

/* ------------------------------------------------------------------ document viewer + evidence extraction */

type Sel = { page: number; start: number; end: number; extract: string; page_label: string };

function offsetWithin(container: Node, node: Node, off: number) {
  const r = document.createRange();
  r.setStart(container, 0);
  r.setEnd(node, off);
  return r.toString().length;
}

export function DocumentView() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const focusEv = Number(sp.get("ev") || 0);
  const { kase, reload: reloadCase } = useCase();
  const [doc, reload] = useLoad<any>(() => api(`/documents/${id}`), [id]);
  const [sel, setSel] = useState<Sel | null>(null);
  const [explanation, setExplanation] = useState("");
  const [clause, setClause] = useState("");
  const [links, setLinks] = useState<LinkDraft[]>([]);
  const [err, setErr] = useState("");
  const write = canWrite(kase.role);
  const viewer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!doc || !focusEv) return;
    const el = document.getElementById(`ev-${focusEv}`);
    if (el) { el.scrollIntoView({ block: "center" }); el.classList.add("flash"); }
  }, [doc, focusEv]);

  const onMouseUp = () => {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return;
    const r = s.getRangeAt(0);
    const pageEl = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest("[data-page]") as HTMLElement | null;
    const a = pageEl(r.startContainer), b = pageEl(r.endContainer);
    if (!a || a !== b) { setErr("Select text within a single page or message part."); return; }
    const start = offsetWithin(a, r.startContainer, r.startOffset), end = offsetWithin(a, r.endContainer, r.endOffset);
    const page = doc.pages.find((p: any) => p.n === Number(a.dataset.page));
    setErr("");
    setSel({ page: page.n, start, end, extract: page.text.slice(start, end), page_label: page.label });
    setClause("");
  };

  const save = async (body: any) => {
    try {
      await api(`/cases/${kase.id}/evidence`, { body: { document_id: doc.id, explanation, links: links.filter((l) => l.claim_id), ...body } });
      setSel(null); setExplanation(""); setLinks([]); window.getSelection()?.removeAllRanges(); reload(); reloadCase();
    } catch (e: any) { setErr(e.message); }
  };
  const patch = async (b: any) => { await api(`/documents/${doc.id}`, { method: "PATCH", body: b }); reload(); };

  if (!doc) return <div className="pad">Loading…</div>;
  const latest = doc.versions[doc.versions.length - 1];
  return (
    <div className="docview">
      <div className="docpane">
        <div className="muted small"><Link to={`/cases/${kase.id}/library/${doc.library}`}>{LIBS[doc.library]}</Link></div>
        <h1>{doc.title}</h1>
        <div className="meta">
          {doc.kind === "email" && <><div><b>From:</b> {doc.sender}</div><div><b>To:</b> {doc.recipients}</div></>}
          <div><b>Date:</b> {doc.doc_date || "—"} · <b>Version:</b> {doc.version_label}
            {doc.versions.length > 1 && <> · versions: {doc.versions.map((v: any) => <Link key={v.id} to={`/cases/${kase.id}/documents/${v.id}`} className={v.id === doc.id ? "cur" : ""}> {v.version_label}</Link>)}</>}
            {latest.id !== doc.id && <span className="warn-text"> · a newer version exists</span>}
          </div>
          {doc.parties.length > 0 && <div><b>Parties:</b> {doc.parties.join(", ")}</div>}
          {doc.thread.length > 1 && <div><b>Thread:</b> {doc.thread.map((t: any) => <Link key={t.id} to={`/cases/${kase.id}/documents/${t.id}`} className={t.id === doc.id ? "cur" : ""}> {t.title}</Link>)}</div>}
          {doc.attachments.length > 0 && <div><b>Attachments:</b> {doc.attachments.map((a: any) => <Link key={a.id} to={`/cases/${kase.id}/documents/${a.id}`}> {a.title}</Link>)}</div>}
          <div><a href={fileUrl(`/documents/${doc.id}/file`)} target="_blank">Open original file <External size={13} /></a></div>
        </div>

        {/* Action 1 and 2 are separate controls: mark the whole document, and set its review status */}
        <div className="actions">
          <button disabled={!write} className={doc.important ? "" : "secondary"} onClick={() => patch({ important: !doc.important })}><Star filled={!!doc.important} /> {doc.important ? "Marked important" : "Mark document important"}</button>
          <label>Review status{" "}
            <select disabled={!write} value={doc.review_status} onChange={(e) => patch({ review_status: e.target.value })}>
              <option value="unreviewed">Unreviewed</option><option value="in_review">In review</option><option value="reviewed">Reviewed</option>
            </select>
          </label>
          {write && doc.kind !== "image" && doc.kind !== "csv" && <span className="muted small">Select text below to extract it as evidence.</span>}
        </div>

        {doc.kind === "image" && (
          <div>
            <img src={fileUrl(`/documents/${doc.id}/file`)} className="docimg" />
            {write && <button className="mt" onClick={() => setSel({ page: 1, start: 0, end: 0, extract: doc.title, page_label: "Image" })}>Extract this image as evidence</button>}
          </div>
        )}
        {doc.kind === "csv" && (
          <table className="tbl small">
            <thead><tr><th>Row</th><th>Date</th><th>Reference</th><th>Description</th><th>Category</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>{doc.transactions.map((t: any) => {
              const ev = doc.evidence.find((e: any) => e.location.row === t.row_no);
              return (
                <tr key={t.id} id={ev ? `ev-${ev.id}` : undefined} className={ev ? "hl-row" : ""}>
                  <td>{t.row_no}</td><td>{t.tx_date}</td><td>{t.reference}</td><td>{t.description}</td><td>{t.category}</td><td className="num">{money(t.amount)}</td>
                  <td>{ev ? <span className="evtag">{ev.ref}</span> : write && <button className="link" onClick={() => setSel({ page: 1, start: 0, end: 0, extract: `${t.tx_date} | ${t.reference} | ${t.description} | ${t.category} | ${t.amount.toFixed(2)}`, page_label: `Row ${t.row_no}`, row: t.row_no } as any)}>Extract row</button>}</td>
                </tr>);
            })}</tbody>
          </table>
        )}
        {doc.kind !== "image" && doc.kind !== "csv" && (
          <div ref={viewer} onMouseUp={write ? onMouseUp : undefined}>
            {doc.pages.map((p: any) => (
              <div key={p.n} className="page">
                <div className="pagehead">{p.label}{doc.kind === "pdf" && <a href={fileUrl(`/documents/${doc.id}/file`) + `#page=${p.n}`} target="_blank"> · open original at this page</a>}</div>
                <PageText page={p} evidence={doc.evidence.filter((e: any) => e.location.page === p.n && e.location.end > e.location.start)} />
              </div>
            ))}
          </div>
        )}
      </div>

      <aside className="evpane">
        {sel && (
          <div className="card extract">
            <div className="h3">Extract evidence</div>
            <blockquote>{sel.extract}</blockquote>
            <div className="small muted">Location: {sel.page_label}{doc.kind === "pdf" ? `, page ${sel.page}` : ""} {sel.end > sel.start && `(chars ${sel.start}–${sel.end})`}</div>
            {(doc.library === "contracts" || doc.library === "legal") && sel.end > sel.start && (
              <label className="block">Clause / provision <input value={clause} placeholder="auto-detected if blank" onChange={(e) => setClause(e.target.value)} /></label>
            )}
            <label className="block">What this evidence shows
              <textarea rows={2} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
            </label>
            <div className="h4">Relates to claims</div>
            <LinkEditor claims={kase.claims} links={links} onChange={setLinks} />
            <div className="row gap mt">
              <button onClick={() => save((sel as any).row ? { row: (sel as any).row } : doc.kind === "image" ? { label: "Whole image" } : { page: sel.page, start: sel.start, end: sel.end, extract: sel.extract, clause: clause || undefined })}>Save evidence item</button>
              <button className="secondary" onClick={() => setSel(null)}>Cancel</button>
            </div>
          </div>
        )}
        {err && <div className="error">{err}</div>}
        <div className="h3">Evidence from this document ({doc.evidence.length})</div>
        {doc.evidence.map((e: any) => <EvidenceCard key={e.id} e={e} onChange={reload} />)}
      </aside>
    </div>
  );
}

function PageText({ page, evidence }: { page: any; evidence: any[] }) {
  // split text into segments at highlight boundaries; container textContent must equal page.text exactly
  const parts = useMemo(() => {
    const cuts = new Set([0, page.text.length]);
    for (const e of evidence) { cuts.add(e.location.start); cuts.add(e.location.end); }
    const pts = [...cuts].sort((a, b) => a - b);
    return pts.slice(0, -1).map((s, i) => ({ s, e: pts[i + 1], evs: evidence.filter((x) => x.location.start <= s && x.location.end >= pts[i + 1]) }));
  }, [page, evidence]);
  return (
    <div className="pagetext" data-page={page.n}>
      {parts.map((p) => p.evs.length
        ? <mark key={p.s} id={p.s === p.evs[0].location.start ? `ev-${p.evs[0].id}` : undefined} title={p.evs.map((e) => e.ref).join(", ")}>{page.text.slice(p.s, p.e)}</mark>
        : <span key={p.s}>{page.text.slice(p.s, p.e)}</span>)}
    </div>
  );
}

export function EvidenceCard({ e, onChange, compact }: { e: any; onChange: () => void; compact?: boolean }) {
  const { kase } = useCase();
  const [adding, setAdding] = useState<LinkDraft[]>([]);
  const write = canWrite(kase.role);
  const delLink = async (id: number) => { await api(`/links/${id}`, { method: "DELETE" }); onChange(); };
  const setRel = async (id: number, relation: string) => { await api(`/links/${id}`, { method: "PATCH", body: { relation } }); onChange(); };
  return (
    <div className="card ev" id={compact ? undefined : `card-ev-${e.id}`}>
      <div className="row between"><Citation e={e} /><span className="muted small">{e.kind}</span></div>
      {!compact && <blockquote>{e.extract}</blockquote>}
      {e.explanation && <div className="small"><b>Shows:</b> {e.explanation}</div>}
      {e.source?.newer_version_available && <div className="warn-text small">Source has a newer version. This item cites {e.source.version_label || e.source.ref}.</div>}
      <div className="links">
        {e.links.map((l: any) => (
          <div key={l.id} className="lnk">
            <Link to={`/cases/${kase.id}/claims/${l.claim_id}`}>{l.claim_ref}</Link>{" "}
            {write ? <select className={`rel ${l.relation}`} value={l.relation} onChange={(x) => setRel(l.id, x.target.value)}><option>supports</option><option>contradicts</option><option>context</option></select> : <span className={`rel ${l.relation}`}>{l.relation}</span>}
            {" "}{l.point}
            {write && <button className="link danger" onClick={() => delLink(l.id)} title="Remove link" aria-label="Remove link"><X size={14} /></button>}
          </div>
        ))}
      </div>
      {write && (adding.length ? (
        <div>
          <LinkEditor claims={kase.claims} links={adding} onChange={setAdding} />
          <button className="small" onClick={async () => { for (const l of adding.filter((x) => x.claim_id)) await api(`/evidence/${e.id}/links`, { body: l }); setAdding([]); onChange(); }}>Save links</button>
        </div>
      ) : <button className="link small" onClick={() => setAdding([{ claim_id: 0, point: "", relation: "supports" }])}>+ Link to a claim</button>)}
    </div>
  );
}

/** A clickable citation that opens the original at the cited location. */
export function Citation({ e }: { e: any }) {
  const { kase } = useCase();
  const to = e.report_id ? `/cases/${kase.id}/reports/${e.report_id}?key=${e.location.key || ""}` : `/cases/${kase.id}/documents/${e.document_id}?ev=${e.id}`;
  return <Link to={to} className="cite" title="Open the original at this location"><b>{e.ref}</b> <span className="small">{e.citation.replace(/^EV-\d+: /, "")}</span></Link>;
}
