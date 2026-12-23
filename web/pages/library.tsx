import { readI } from "../../shared/readI";
import { areaTile } from "../areas";
import { EmptyState, Field, Textarea, useConfirm, DateInput, DateRange, SearchInput, Modal, Button, useToast, PageSkeleton, SkeletonRows, SkeletonLines, Menu, Segmented, type MenuItem } from "../ui";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, apiUpload, fileUrl, money, LIBS, fmtDate, label } from "../api";
import { useLoad, useCase, canWrite, PageHead, useAction, ErrorBox, claimTask, useTrash } from "../shared";
import { LinkEditor, type LinkDraft } from "./evidence";
import { useAiOn, DocDetailsAi, CategoriesAi, LibraryDetailsAi, missingDetails } from "../assist";
import { cat } from "./financial";
import { flowText } from "../flowText";
import { AREA_SEL, AreaPicker, DocPages, FindBar, PageRail, SelectionPopover, areaMarks, areaUrl, findHits, layerSpan, pageElement, useNarrow, type AiMark, type Region } from "./viewer";
import { Star, X, External, Upload, ArrowLeft, Plus, Alert, Paperclip, Check, Sparkle, PenLine, Trash, ScanText, Package, Mail, Chart, FileText, ChevronDown } from "../icons";

const LEAD: Record<string, string> = {
  correspondence: "Emails, letters and messages between the parties. Email attachments are imported with their message.",
  contracts: "Agreements, schedules and amendments. Import an amendment as a new version of the original.",
  legal: "Legislation, regulations, decisions, rules and guidance.",
  reports: "Expert and site reports, meeting records and photos.",
  financial: "Invoices, statements and spreadsheets of amounts. Financial scenarios add up the rows of a CSV file, so save an Excel ledger as CSV to calculate with it.",
};
const ACCEPT: Record<string, string> = {
  correspondence: ".eml,.msg,.pdf,.docx,.txt,.zip", contracts: ".pdf,.docx,.txt,.zip", legal: ".pdf,.docx,.txt,.zip", reports: ".pdf,.docx,.xlsx,.txt,.png,.jpg,.jpeg,.zip", financial: ".csv,.xlsx,.pdf,.docx,.txt,.zip",
};

// Attachments imported before titles became the bare file name carry " (attachment to: <subject>)".
// The page shows the link to the email instead, so the suffix is hidden here; the stored title is not changed.
const shortTitle = (d: { title: string; parent_id?: number | null }) => (d.parent_id ? d.title.replace(/ \(attachment to: [^]*\)$/, "") : d.title);
type Row = { id: number; parent_id?: number | null; from_zip?: number | null };
/**
 * The list as shown: each email, then (when `open(email)`) its attachments folded under it, with files unpacked
 * from a zip under their zip. An attachment whose email is not in the list stands on its own.
 */
function foldAttachments<T extends Row>(rows: T[], open: (email: T, kids: T[]) => boolean): { d: T; depth: number; email?: T }[] {
  const ids = new Set(rows.map((r) => r.id));
  const out: { d: T; depth: number; email?: T }[] = [];
  for (const r of rows.filter((x) => !x.parent_id || !ids.has(x.parent_id))) {
    out.push({ d: r, depth: 0 });
    const kids = rows.filter((x) => x.parent_id === r.id);
    if (!kids.length || !open(r, kids)) continue;
    const kidIds = new Set(kids.map((k) => k.id));
    for (const k of kids.filter((x) => !x.from_zip || !kidIds.has(x.from_zip))) {
      out.push({ d: k, depth: 1, email: r });
      for (const z of kids.filter((x) => x.from_zip === k.id)) out.push({ d: z, depth: 2, email: r });
    }
  }
  return out;
}
const zipDoc = (d: { title: string }) => /\.zip$/i.test(d.title);

/** "Name <a@b>, C <c@d>" → the first name (or address), "+N" for the rest; the full list is in the tooltip and for screen readers. */
function People({ list }: { list?: string | null }) {
  if (!list) return <span className="muted">—</span>;
  const people = [...list.matchAll(/"?([^"<>,;]*?)"?\s*<([^>]+)>|([^\s,;<>"]+@[^\s,;<>"]+)/g)].map((m) => (m[1] || "").trim() || m[2] || m[3]);
  if (!people.length) return <>{list}</>;
  return (
    <span className="people" title={list}>
      <span aria-hidden="true">{people[0]}{people.length > 1 && <span className="muted"> +{people.length - 1}</span>}</span>
      <span className="sr-only">{list}</span>
    </span>
  );
}

const personName = (s: string) => s.replace(/\s*<[^>]*>\s*$/, "").trim() || s;
const hopDate = (h: { day: string | null; sent: string }) => (h.day ? fmtDate(h.day) : h.sent);

/**
 * A forwarded email: the original's header (its sender, recipients, date and subject are the email's own fields),
 * and the forwards around it as one line that opens into the chain. The Message header page below still shows the
 * file's own outer header, unchanged.
 */
function ForwardedHeader({ f }: { f: { original: any; chain: any[] } }) {
  const o = f.original, first = f.chain[0];
  return (
    <section className="fwd" aria-labelledby="fwd-title">
      <h2 id="fwd-title" className="fwd-title">Original email</h2>
      <dl className="dl meta fwd-orig">
        <dt>From</dt><dd>{o.from || "—"}</dd>
        <dt>To</dt><dd>{o.to || "—"}</dd>
        {o.cc && <><dt>Cc</dt><dd>{o.cc}</dd></>}
        <dt>Sent</dt><dd>{o.sent}</dd>
        <dt>Subject</dt><dd>{o.subject || "—"}</dd>
      </dl>
      <details className="fwd-chain">
        <summary>Forwarded by {personName(first.from)} on {hopDate(first)}{f.chain.length > 1 ? ` · ${f.chain.length - 1} earlier ${f.chain.length === 2 ? "forward" : "forwards"}` : ""}</summary>
        <ol>
          {f.chain.map((h, i) => <li key={i}><span className="strong">{h.from}</span> to {h.to || "—"}{h.cc ? <>, cc {h.cc}</> : null}<span className="muted"> · {h.sent} · {h.subject}</span></li>)}
        </ol>
      </details>
    </section>
  );
}

const fmtSize = (n?: number | null) => n == null ? "" : n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
const fileIcon = (a: any) => /\.zip$/i.test(a.title) ? <Package size={16} /> : a.kind === "email" ? <Mail size={16} /> : a.kind === "csv" ? <Chart size={16} /> : <FileText size={16} />;

/** One attachment: type icon, name, size, pages and how its text was read. */
function AttachmentRow({ caseId, emailId, a }: { caseId: number; emailId: number; a: any }) {
  const name = shortTitle({ ...a, parent_id: emailId });
  const ocr = a.ocr && (a.ocr.state === "pending" ? <span className="att-ocr pending"><ScanText size={12} />Reading {a.ocr.pages} {a.ocr.pages === 1 ? "page" : "pages"} (OCR)</span>
    : a.ocr.state === "done" ? <span className="att-ocr"><ScanText size={12} />OCR on {a.ocr.pages} {a.ocr.pages === 1 ? "page" : "pages"}</span>
    : <span className="att-ocr none"><ScanText size={12} />Scanned, no words found</span>);
  const facts = [fmtSize(a.size), a.page_count ? `${a.page_count} ${a.page_count === 1 ? "page" : "pages"}` : ""].filter(Boolean).join(" · ");
  return (
    <Link className="att-row" to={`/cases/${caseId}/documents/${a.id}`}>
      <span className="att-icon" aria-hidden="true">{fileIcon(a)}</span>
      <span className="att-name">{name}</span>
      <span className="att-facts">{facts}{facts && ocr ? <span aria-hidden="true"> · </span> : null}{ocr}</span>
    </Link>
  );
}

/** An email's attachments; files unpacked from a zip are listed, indented, under their zip. */
function AttachmentList({ caseId, emailId, items }: { caseId: number; emailId: number; items: any[] }) {
  const ids = new Set(items.map((a) => a.id));
  const top = items.filter((a) => !a.from_zip || !ids.has(a.from_zip));
  return (
    <section className="attlist" aria-labelledby="att-title">
      <h2 id="att-title" className="attlist-title"><Paperclip size={14} aria-hidden="true" />Attachments <span className="muted">{items.length}</span></h2>
      <ul>{top.map((a) => {
        const inside = items.filter((x) => x.from_zip === a.id);
        return <li key={a.id}>
          <AttachmentRow caseId={caseId} emailId={emailId} a={a} />
          {inside.length > 0 && <ul className="att-zip" aria-label={`Files from ${a.title}`}>{inside.map((x) => <li key={x.id}><AttachmentRow caseId={caseId} emailId={emailId} a={x} /></li>)}</ul>}
        </li>;
      })}</ul>
    </section>
  );
}

export function Library() {
  const { lib = "correspondence" } = useParams();
  const { kase, reload: reloadCase, version } = useCase();
  const [f, setF] = useState<Record<string, string>>({});
  const [url, setUrl] = useSearchParams();
  const [importing, setImporting] = useState(url.get("import") === "1");
  const [dropped, setDropped] = useState<File[]>([]);
  const [overLib, dragOnLib] = useDragOver();
  // ?import=1 (from the case overview) opens the import dialog straight away.
  useEffect(() => { if (url.get("import") === "1") { setImporting(true); setUrl({}, { replace: true }); } }, [url]);
  // "All libraries" searches the whole case; the rows then say which library each document is in.
  const where: Record<string, string> = f.all ? {} : { library: lib };
  const qs = new URLSearchParams({ ...where, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }).toString();
  const [docs, reload, loadErr] = useLoad<any[]>(() => api(`/cases/${kase.id}/documents?${qs}`), [kase.id, qs, version]);
  // A date filter drops documents that have no date: count them so the page can say so.
  const undatedQs = new URLSearchParams({ ...where, nodate: "1", ...Object.fromEntries(Object.entries(f).filter(([k, v]) => v && k !== "from" && k !== "to")) }).toString();
  const [undated] = useLoad<any[]>(() => (f.from || f.to ? api(`/cases/${kase.id}/documents?${undatedQs}`) : Promise.resolve([])), [kase.id, undatedQs, !!(f.from || f.to)]);
  const hiddenUndated = f.from || f.to ? undated?.length || 0 : 0;
  const nav = useNavigate();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? (e.target.checked ? "1" : "") : e.target.value });
  useEffect(() => { setF({}); if (url.get("import") !== "1") setImporting(false); }, [lib]);
  const filtered = Object.values(f).some(Boolean);
  const write = canWrite(kase.role);
  const ai = useAiOn();
  const [aiFill, setAiFill] = useState(false);
  // Six filters over a handful of rows is noise: search alone, the rest behind "More filters".
  const [moreOpen, setMoreOpen] = useState(false);
  const extra = ["from", "to", "party", "status", "claim", "important"].filter((k) => f[k]).length;
  const missing = (docs || []).filter(missingDetails);
  // Attachments fold under their email; they open by themselves when a search or filter found them, or one has evidence.
  const [openEmails, setOpenEmails] = useState<Record<number, boolean>>({});
  const shown = foldAttachments(docs || [], (e, kids) => openEmails[e.id] ?? (filtered || kids.some((k) => k.evidence_count > 0)));
  const rows = shown.map((x) => x.d);
  // Point at an email or file of its own first; an attachment only when nothing else is left.
  // Only a document with text to select can become evidence; an email or a file of its own comes before an attachment.
  const noEvidence = rows.find((d) => d.has_text && !d.evidence_count && !d.parent_id) ?? rows.find((d) => d.has_text && !d.evidence_count);
  return (
    <div className="pad">
      <PageHead icon={areaTile(lib!)} title={LIBS[lib]} lead={LEAD[lib]}>
        {write && <button onClick={() => setImporting(true)}><Upload size={15} />Import documents</button>}
      </PageHead>
      {importing && <ImportForm lib={lib} docs={docs || []} initial={dropped} onClose={() => { setImporting(false); setDropped([]); }} onDone={() => { reload(); reloadCase(); }} />}
      <div className="filters">
        <SearchInput className="grow" placeholder="Search title and text" label="Search documents" value={f.q || ""} onChange={(q) => setF({ ...f, q, all: q ? f.all : "" })} />
        {f.q && <label className="inl chkbox"><input type="checkbox" checked={f.all === "1"} onChange={set("all")} /> All libraries</label>}
        <button type="button" className="secondary" aria-expanded={moreOpen || extra > 0} onClick={() => setMoreOpen(!moreOpen)}>More filters{extra > 0 && <span className="count-pill">{extra}</span>}</button>
        {write && ai && missing.length > 0 && <button type="button" className="secondary" onClick={() => setAiFill(true)}>Fill in missing details with AI</button>}
        {filtered && <button className="link" onClick={() => setF({})}>Clear filters</button>}
      </div>
      {aiFill && <LibraryDetailsAi docs={docs || []} onClose={() => setAiFill(false)} onDone={() => { setAiFill(false); reload(); reloadCase(); }} />}
      {(moreOpen || extra > 0) && <div className="filters more">
        <DateRange from={f.from || ""} to={f.to || ""} labels={["Date from", "Date to"]} onChange={(from, to) => setF({ ...f, from, to })} />
        <input placeholder="Party" aria-label="Party" value={f.party || ""} onChange={set("party")} />
        <select aria-label="Review status" value={f.status || ""} onChange={set("status")}>
          <option value="">Any review status</option><option value="unreviewed">Unreviewed</option><option value="in_review">In review</option><option value="reviewed">Reviewed</option>
        </select>
        {kase.claims.length > 0 && <select aria-label="Linked claim" value={f.claim || ""} onChange={set("claim")}>
          <option value="">Any linked claim</option>
          {kase.claims.map((c: any) => <option key={c.id} value={c.id}>{c.ref} {c.title}</option>)}
        </select>}
        <label className="inl chkbox"><input type="checkbox" checked={f.important === "1"} onChange={set("important")} /> Important only</label>
      </div>}
      {write && <label className={`dropzone slim ${overLib ? "over" : ""}`} {...dragOnLib}>
        <Upload size={16} />
        <span><span className="dz-main">Drop files here</span> <span className="dz-sub">or choose them, to import into {LIBS[lib]} ({ACCEPT[lib].replaceAll(",", ", ")})</span></span>
        <input type="file" multiple accept={ACCEPT[lib]} aria-label={`Import files into ${LIBS[lib]}`}
          onChange={(e) => { const list = [...(e.target.files || [])]; e.target.value = ""; if (list.length) { setDropped(list); setImporting(true); } }} />
      </label>}
      <ErrorBox msg={loadErr || ""} />
      {docs && (docs.length > 0 || filtered) && <div className="resultcount">{docs.length} {docs.length === 1 ? "document" : "documents"}{filtered ? " match the filters" : ""}</div>}
      {hiddenUndated > 0 && <div className="notice small row between gap wrap" role="status"><span><Alert size={14} /> {hiddenUndated === 1 ? "1 document has" : `${hiddenUndated} documents have`} no date, so the date filter hides {hiddenUndated === 1 ? "it" : "them"}.</span>
        <button type="button" className="secondary sm" onClick={() => setF({ ...f, from: "", to: "" })}>Remove the date filter</button></div>}
      {docs && docs.length === 0 && !filtered ? (
        <EmptyState icon={areaTile(lib!, "lg")} title={`No documents in ${LIBS[lib]} yet`}
          action={write ? <button onClick={() => setImporting(true)}><Upload size={15} />Import documents</button> : undefined}>
          {write ? <>Add files from your computer. Accepted: {ACCEPT[lib].replaceAll(",", ", ")}.</> : "Documents imported by your team will appear here."}
        </EmptyState>
      ) : (
        <table className="tbl doclist">
          <thead><tr><th>Document</th><th>Date</th><th>{lib === "correspondence" ? "From / to" : "Parties"}</th><th>Version</th><th>Review</th><th className="num">Evidence</th><th>Claims</th></tr></thead>
          <tbody>
            {docs && shown.map(({ d, depth, email }) => {
              const nested = depth > 0, open = openEmails[d.id] ?? shown.some((x) => x.email?.id === d.id);
              // An attachment repeats nothing its email already says: its date, sender and version show only when they differ.
              const same = (k: "doc_date" | "sender" | "version_label") => !!email && (email as any)[k] === d[k];
              return (
              <tr key={d.id} className={`clickrow${nested ? ` attrow depth${depth}` : ""}`} onClick={(e) => { if (!(e.target as HTMLElement).closest("a, button")) nav(`/cases/${kase.id}/documents/${d.id}`); }}>
                <td>
                  {d.important ? <Star filled className="star inline-star" aria-label="Important" /> : null}
                  {nested && <span className="attclip" aria-label={depth === 2 ? "File from the zip" : "Attachment"}>{depth === 2 ? <span className="zipline" /> : <Paperclip size={14} />}</span>}
                  <Link className="strong" to={`/cases/${kase.id}/documents/${d.id}`}>{shortTitle(d)}</Link>
                  <div className="muted small">{d.parent_id && !nested ? <span className="from-email">From email: <Link to={`/cases/${kase.id}/documents/${d.parent_id}`}>{d.parent_title || "an email"}</Link>{d.parent_date ? `, ${fmtDate(d.parent_date)}` : ""} · </span>
                      : d.library !== lib ? <span className="from-email">{d.zip_name ? `From ${d.zip_name}, in ${LIBS[d.library]}` : `From ${LIBS[d.library]}`} · </span> : ""}
                    {d.also_library && d.also_library !== lib && <span className="also-in">Also in {LIBS[d.also_library]}</span>}<span className="kind">{zipDoc(d) ? "ZIP" : label(d.kind)}</span>
                    {d.attachment_count > 0 && <> · <button type="button" className="link small att-toggle" aria-expanded={open} onClick={() => setOpenEmails({ ...openEmails, [d.id]: !open })}>
                      <Paperclip size={12} aria-hidden="true" />{d.attachment_count} {d.attachment_count === 1 ? "attachment" : "attachments"}<ChevronDown size={12} className="chev" aria-hidden="true" /></button></>}
                    {missingDetails(d) && <span className="missing-tag">Details missing</span>}</div>
                </td>
                <td className="nowrap">{same("doc_date") ? null : fmtDate(d.doc_date) || <span className="muted">—</span>}</td>
                <td className="small">{lib === "correspondence" ? <>{!same("sender") && !(nested && !d.sender) && <People list={d.sender} />}{!nested && <div className="muted"><People list={d.recipients} /></div>}{d.forwarded_by && <div className="muted fwd-by">Forwarded by {personName(d.forwarded_by)}</div>}</> : d.parties.join(", ") || <span className="muted">—</span>}</td>
                <td className="small">{same("version_label") ? null : d.version_label}</td>
                <td><span className={`badge ${d.review_status}`}>{label(d.review_status)}</span></td>
                <td className="num">{d.evidence_count || <span className="muted">—</span>}</td>
                <td className="small nowrap">{d.claim_refs ? String(d.claim_refs).split(",").join(", ") : <span className="muted">—</span>}</td>
              </tr>
            ); })}
            {docs && !docs.length && <tr><td colSpan={7} className="muted">No documents match these filters. <button className="link" onClick={() => setF({})}>Clear filters</button></td></tr>}
            {!docs && !loadErr && <SkeletonRows cols={7} />}
          </tbody>
        </table>
      )}
      {docs && docs.length > 0 && !filtered && (
        <div className="nexthint">
          <span className="nextlabel">Next</span>
          {lib === "financial" && docs.some((d) => d.kind === "csv")
            ? <span>Add up these rows in <Link to={`/cases/${kase.id}/scenarios`}>Financial scenarios</Link>, or open a claim and use "Calculate the amount".</span>
            : noEvidence
            ? <span>Open <Link to={`/cases/${kase.id}/documents/${noEvidence.id}`}>{shortTitle(noEvidence)}</Link> and select the passages that prove a point: each becomes an evidence item you can cite in a claim.</span>
            : kase.claims.length ? <span>The evidence is marked. <Link to={`/cases/${kase.id}/claims`}>Go to the claims</Link> to draft and approve them.</span>
            : <span>The evidence is marked. <Link to={`/cases/${kase.id}/claims`}>List the claims</Link>: one for each thing you are asking for.</span>}
        </div>
      )}
    </div>
  );
}

function ImportForm({ lib, docs, onDone, onClose, initial }: { lib: string; docs: any[]; onDone: () => void; onClose: () => void; initial?: File[] }) {
  const { kase } = useCase();
  const { busy, err, run } = useAction();
  const [files, setFiles] = useState<File[]>(initial || []);
  const [over, dragOn] = useDragOver();
  const bad = files.filter((f) => fileProblem(f, lib));
  const one = files.length === 1 && !isZip(files[0]);
  const toast = useToast();
  const imp = useImport();
  const [filed, setFiled] = useState<number[] | null>(null);
  if (filed) return <ShowInLibrary ids={filed} onClose={onClose} onDone={() => { onDone(); onClose(); }} />;
  return (
    <>
    <Modal size="lg" title={`Import into ${LIBS[lib]}`} busy={!!busy} onClose={onClose}
      description={<>Accepted: {ACCEPT[lib].replaceAll(",", ", ")}. A .zip is opened and each file in it is imported.{lib === "financial" && " CSV files need the columns date and amount (or debit and credit); reference, description and category are optional. Dates are read day first."} Up to 50 MB per file.</>}
      onSubmit={async (e) => {
        const form = new FormData(e.currentTarget); form.append("library", lib);
        let r: ImportResult = { ids: [], skipped: [], ledgers: [] };
        const ok = await run(async () => {
          r = await imp.send(kase.id, files.map((f) => ({ f })), form, (left) => { setFiles(left.map((x) => x.f)); onDone(); });
        });
        if (!ok) return;
        toast(importNote(r)); onDone();
        // Emails with attachments: offer to file the attachments in other libraries too.
        if (r.ids.length) setFiled(r.ids); else onClose();
      }}
      footer={<><Button type="button" variant="secondary" disabled={!!busy} onClick={onClose}>Cancel</Button><Button loading={!!busy} disabled={!files.length || bad.length > 0}>{busy ? "Importing…" : `Import ${files.length > 1 ? `${files.length} files` : "file"}`}</Button></>}>
      <ErrorBox msg={err} />
      <label className={`dropzone ${files.length ? "has-files" : ""} ${over ? "over" : ""}`} {...dragOn}>
        <Upload size={20} />
        <span className="dz-main">{files.length ? `${plural(files.length)} selected` : "Choose files or drop them here"}</span>
        <span className="dz-sub">{files.length ? "Click or drop to choose again" : "You can select several at once."}</span>
        <input type="file" multiple accept={ACCEPT[lib]} onChange={(e) => setFiles([...(e.target.files || [])])} />
      </label>
      <FileList files={files} problem={(f) => fileProblem(f, lib)} onRemove={(i) => setFiles(files.filter((_, j) => j !== i))} />
      {busy && imp.status}
      <div className="grid2">
        {one && <label className="block">Title <span className="opt">optional</span><input name="title" placeholder={files[0].name.replace(/\.[^.]+$/, "")} /></label>}
        <label className="block">Document date <span className="opt">optional</span><DateInput name="doc_date" /></label>
        <label className="block">Parties <span className="opt">optional, comma separated</span><input name="parties" /></label>
        {one && docs.length > 0 && <label className="block">This file is
          <select name="version_of" defaultValue="">
            <option value="">A new document</option>
            {docs.filter((d) => !d.parent_id).map((d) => <option key={d.id} value={d.id}>A new version of: {d.title}</option>)}
          </select></label>}
        {one && docs.length > 0 && <label className="block">Version label <span className="opt">optional</span><input name="version_label" placeholder="e.g. Amendment 1" /></label>}
      </div>
    </Modal>
    {imp.modal}
    </>
  );
}

const ALL_LIBS = ["correspondence", "contracts", "legal", "reports", "financial"];
/**
 * Show in library: a document stays in its own library (an attachment under its email) and can also show in one
 * more. It is the same document (one file, one review, the same evidence and OCR), not a copy. The suggestion comes
 * from the AI when it is set up, else from the file name; nothing changes until the user saves. `ids` are documents
 * (an email stands for its attachments). After an import it opens only when there is a suggestion; `manual` always.
 */
export function ShowInLibrary({ ids, manual, onClose, onDone }: { ids: number[]; manual?: boolean; onClose: () => void; onDone: () => void }) {
  const { kase } = useCase();
  const toast = useToast();
  const { busy, err, run } = useAction();
  const [items, setItems] = useState<any[] | null>(null);
  const [pick, setPick] = useState<Record<number, string>>({});
  const [loadErr, setLoadErr] = useState("");
  useEffect(() => {
    api(`/cases/${kase.id}/library-suggestions`, { body: { ids } }).then((r: any[]) => {
      if (!r.length || (!manual && !r.some((x) => x.suggest && x.suggest !== x.current))) return onClose();
      // Those with a suggestion first: they are the ones to look at.
      setItems(manual ? r : [...r].sort((a, b) => Number(!!b.suggest) - Number(!!a.suggest)));
      setPick(Object.fromEntries(r.map((x) => [x.id, manual ? x.current : x.suggest || x.current])));
    }, (e) => setLoadErr(e.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = (items || []).filter((x) => pick[x.id] !== x.current);
  const save = () => run(async () => {
    for (const x of changed) await api(`/documents/${x.id}`, { method: "PATCH", body: { also_library: pick[x.id] } });
    toast(changed.length ? `${changed.length === 1 ? "1 document" : `${changed.length} documents`} also shown in ${changed.length === 1 && pick[changed[0].id] ? LIBS[pick[changed[0].id]] : "another library"}. ${changed.length === 1 ? "It stays" : "They stay"} where ${changed.length === 1 ? "it was" : "they were"} too.` : "Nothing changed.");
    onDone();
  });
  if (!items && !loadErr) return null;
  const one = items?.length === 1;
  const home = (x: any) => (x.attachment ? "Only under its email" : `Only in ${LIBS[x.library]}`);
  return (
    <Modal title={manual && one ? "Show in library" : "Where else should these show?"} busy={!!busy} onClose={onClose}
      description={<>{one ? "It stays where it is" : "Each one stays where it is"}{items?.some((x) => x.attachment) ? " (an attachment under its email)" : ""}. Choose a library to show {one ? "it" : "it"} there as well: the same file, with the same review, evidence and OCR, not a copy.</>}
      onSubmit={(e) => { e.preventDefault(); save(); }}
      footer={<><Button type="button" variant="secondary" disabled={!!busy} onClick={onClose}>{manual ? "Cancel" : "Not now"}</Button><Button loading={!!busy} disabled={!items}>{changed.length ? `Save ${changed.length === 1 ? "1 change" : `${changed.length} changes`}` : "Done"}</Button></>}>
      <ErrorBox msg={loadErr || err} />
      {items && <ul className="attlib">{items.map((x) => (
        <li key={x.id}>
          <label className="attlib-row">
            <span className="attlib-name"><span className="att-icon" aria-hidden="true">{fileIcon(x)}</span>{shortTitle({ ...x, parent_id: x.attachment ? 1 : null })}</span>
            <select value={pick[x.id]} onChange={(e) => setPick({ ...pick, [x.id]: e.target.value })} aria-label={`Also show ${x.title} in`}>
              <option value="">{home(x)}</option>
              {ALL_LIBS.filter((l) => l !== x.library).map((l) => <option key={l} value={l}>Also in {LIBS[l]}</option>)}
            </select>
          </label>
          {x.suggest && x.why && <p className="attlib-why small muted"><span className="sugg-tag">{x.engine === "name" ? "From the file name" : "AI"}: {LIBS[x.suggest]}</span> {x.why}</p>}
        </li>
      ))}</ul>}
    </Modal>
  );
}

/** A .zip attached to an email: unpack it once, and its files become attachments of the same email. */
function UnpackZip({ doc, write, onDone }: { doc: any; write: boolean; onDone: () => void }) {
  const { busy, err, run } = useAction();
  const toast = useToast();
  const zip = useZipPassword();
  const [filed, setFiled] = useState<number[] | null>(null);
  if (filed) return <ShowInLibrary ids={filed} onClose={() => { setFiled(null); onDone(); }} onDone={() => { setFiled(null); onDone(); }} />;
  if (doc.zip.unpacked) return <p className="muted small">This zip is unpacked: its files are listed with the email's attachments.</p>;
  if (!write) return null;
  const unpack = () => run(async () => {
    const r: ImportResult = await zip.send((password) => api(`/documents/${doc.id}/unpack`, { body: { password } }));
    toast(importNote(r).replace(/^Imported/, "Unpacked"));
    onDone();
    if (r.ids.length) setFiled(r.ids);
  });
  return (
    <>
      <div className="notice small row between gap wrap">
        <span>This is a zip file. Unpack it to add each file inside as an attachment of the same email.</span>
        <Button size="sm" variant="secondary" loading={busy} onClick={unpack}>{busy ? "Unpacking…" : "Unpack zip"}</Button>
      </div>
      <ErrorBox msg={err} />
      {zip.modal}
    </>
  );
}

const isZip = (f: File) => /\.zip$/i.test(f.name);

/**
 * Sends a request that may open a password-protected zip. When the server says the zip needs its
 * password (or the one given is wrong), asks for it in a small modal and sends again. The password
 * lives only in this call: it is not kept in state after the request, stored or sent anywhere else.
 */
function useZipPassword() {
  const [ask, setAsk] = useState<{ msg: string; wrong: boolean; answer: (pw: string | null) => void } | null>(null);
  const send = async <T,>(fn: (pw?: string) => Promise<T>): Promise<T> => {
    let pw: string | undefined;
    for (;;) {
      try { return await fn(pw); } catch (e: any) {
        if (e.code !== "zip_password" && e.code !== "zip_password_wrong") throw e;
        const got = await new Promise<string | null>((answer) => setAsk({ msg: e.message, wrong: e.code === "zip_password_wrong", answer }));
        setAsk(null);
        if (got === null) throw new Error("Nothing was imported: the zip needs its password.");
        pw = got;
      }
    }
  };
  const modal = ask && <ZipPasswordModal key={ask.msg + ask.wrong} msg={ask.msg} wrong={ask.wrong} onAnswer={ask.answer} />;
  return { send, modal };
}

function ZipPasswordModal({ msg, wrong, onAnswer }: { msg: string; wrong: boolean; onAnswer: (pw: string | null) => void }) {
  const [pw, setPw] = useState("");
  return (
    <Modal size="sm" title="Zip password" onClose={() => onAnswer(null)}
      description={wrong ? undefined : <>{msg} Type it to open the zip. It is used once and not saved.</>}
      onSubmit={() => onAnswer(pw)}
      footer={<><Button type="button" variant="secondary" onClick={() => onAnswer(null)}>Cancel</Button><Button disabled={!pw}>Open zip</Button></>}>
      {wrong && <div className="error" role="alert">{msg}</div>}
      <label className="block">Password<input type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
    </Modal>
  );
}

/* ------------------------------------------------------------------ add documents: one drop for every kind of file */

// A first guess from the file itself; the person can change it, and the AI checks it after import.
export function guessLibrary(f: File): string {
  const n = f.name.toLowerCase(), ext = n.split(".").pop() || "";
  if (ext === "eml" || ext === "msg") return "correspondence";
  if (ext === "csv" || ext === "xlsx") return "financial";
  if (["png", "jpg", "jpeg"].includes(ext)) return "reports";
  if (/contract|agreement|schedule|amend|deed|subcontract|terms/.test(n)) return "contracts";
  if (/invoice|statement|ledger|payment|receipt|claim_?\d/.test(n)) return "financial";
  if (/report|minutes|survey|inspection|expert|photo|programme/.test(n)) return "reports";
  if (/act|regulation|decision|judg|ruling|statute|code|guidance/.test(n)) return "legal";
  return "correspondence";
}
/** Highlights a dropzone while files are dragged over it (hover does not fire during a drag). */
function useDragOver() {
  const [over, setOver] = useState(false);
  const off = () => setOver(false);
  return [over, { onDragEnter: () => setOver(true), onDragLeave: off, onDrop: off }] as const;
}

// Kept in step with IMPORTABLE in server/routes/documents.ts and the upload limit there.
export const OK_EXT = /\.(eml|msg|pdf|docx|xlsx|txt|csv|png|jpe?g|zip)$/i;
const MAX_MB = 50;
const extRe = (accept: string) => new RegExp(`(${accept.split(",").map((e) => "\\" + e).join("|")})$`, "i");
/** Why a file cannot be imported, in words for the user, or null when it can. */
function fileProblem(f: File, lib?: string): string | null {
  if (!OK_EXT.test(f.name)) return "This type cannot be imported. Save it as PDF, or as .eml for an email.";
  if (lib && !extRe(ACCEPT[lib]).test(f.name)) return `Not accepted in ${LIBS[lib]}: import it into ${LIBS[guessLibrary(f)]} instead.`;
  if (f.size > MAX_MB * 1024 * 1024) return `Larger than ${MAX_MB} MB. Split it or save a smaller copy.`;
  return null;
}
type ImportResult = { ids: number[]; skipped: { name: string; reason: string }[]; ledgers: { name: string; rows: number; total: number }[] };
/** What an import did, in one sentence: what came in, and any file left out because the case already has it. */
function importNote(r: ImportResult) {
  const docs = (n: number) => `${n} ${n === 1 ? "document" : "documents"}`;
  const left = r.skipped.map((x) => `${x.name} is ${x.reason}`).join("; ");
  if (!r.ids.length) return `Nothing new imported: ${left}.`;
  const rows = r.ledgers.map((x) => ` ${x.name}: ${x.rows} ${x.rows === 1 ? "row" : "rows"} adding up to ${money(x.total)}; check this against your file.`).join("");
  return `Imported ${docs(r.ids.length)}.${rows}${left ? ` Skipped: ${left}.` : ""}`;
}
const plural = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
// The proxy in front of the server refuses a request over 100 MB, so an import goes up in batches under this.
const BATCH_BYTES = 90 * 1024 * 1024;
/** Splits the files, in order, into batches whose sizes add up to less than BATCH_BYTES (a file is at most 50 MB). */
export function batchFiles<T extends { f: File }>(items: T[]): T[][] {
  const out: T[][] = [];
  let cur: T[] = [], size = 0;
  for (const x of items) {
    if (cur.length && size + x.f.size > BATCH_BYTES) { out.push(cur); cur = []; size = 0; }
    cur.push(x); size += x.f.size;
  }
  if (cur.length) out.push(cur);
  return out;
}

type Progress = { sent: number; reading: boolean; batch: number; batches: number; files: number };
/**
 * Imports files in batches under 90 MB, one request each, asking for a zip password when one is needed.
 * Each batch is stored all or nothing. When a batch fails, the batches before it stay imported:
 * onPartial gets the files still to import (so the form can offer just those again) and the error says so.
 */
function useImport() {
  const zip = useZipPassword();
  const [p, setP] = useState<Progress | null>(null);
  const send = async <T extends { f: File; lib?: string }>(caseId: number, items: T[], fields: FormData, onPartial: (left: T[]) => void): Promise<ImportResult> => {
    const groups = batchFiles(items);
    const total = items.reduce((n, x) => n + x.f.size, 0) || 1;
    const out: ImportResult = { ids: [], skipped: [], ledgers: [] };
    let done = 0;
    try {
      for (const [i, g] of groups.entries()) {
        const fd = new FormData();
        fields.forEach((v, k) => fd.append(k, v));
        for (const x of g) { fd.append("files", x.f); if (x.lib) fd.append("libraries", x.lib); }
        const size = g.reduce((n, x) => n + x.f.size, 0);
        const show = (s: number) => setP({ sent: (done + s * size) / total, reading: s >= 1, batch: i + 1, batches: groups.length, files: g.length });
        show(0);
        try {
          const r = await zip.send((pw) => { if (pw !== undefined) fd.set("password", pw); show(0); return apiUpload<ImportResult>(`/cases/${caseId}/documents`, fd, show); });
          out.ids.push(...r.ids); out.skipped.push(...r.skipped); out.ledgers.push(...r.ledgers);
        } catch (e: any) {
          if (!i) throw e;
          onPartial(groups.slice(i).flat());
          const n = out.ids.length;
          throw new Error(`Batch ${i + 1} of ${groups.length} was not imported: ${e.message} The ${n} ${n === 1 ? "document" : "documents"} from the earlier batches ${n === 1 ? "is" : "are"} in the library; the files below are the ones still to import.`);
        }
        done += size;
      }
      return out;
    } finally { setP(null); }
  };
  return { send, modal: zip.modal, status: p && <UploadStatus p={p} /> };
}

/** Two steps the person can see: the upload (with how far it is), then the server reading the files. */
function UploadStatus({ p }: { p: Progress }) {
  const pct = Math.min(100, Math.round(p.sent * 100));
  const part = p.batches > 1 ? ` (batch ${p.batch} of ${p.batches})` : "";
  return (
    <div className="upload-status">
      <div className={`progress ${p.reading ? "busy" : ""}`} role="progressbar" aria-label={p.reading ? "Reading the files" : "Uploading"}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <p role="status">{p.reading
        ? <>Reading {plural(p.files)}{part} (emails, PDFs and zips). Large files can take a minute: keep this window open.</>
        : <>Uploading{part}… {pct}% of all files</>}</p>
    </div>
  );
}

/** Drop any mix of files: each goes to the library it most likely belongs in; with AI on, the AI then checks the library, title, date and parties. */
export function AddDocuments({ onClose, onDone, initial }: { onClose: () => void; onDone: () => void; initial?: File[] }) {
  const { kase } = useCase();
  const ai = useAiOn();
  const toast = useToast();
  const { busy, err, run } = useAction();
  const [files, setFiles] = useState<{ f: File; lib: string }[]>(() => (initial || []).map((f) => ({ f, lib: guessLibrary(f) })));
  const [over, dragOn] = useDragOver();
  const [fresh, setFresh] = useState<any[] | null>(null);
  const imp = useImport();
  const bad = files.filter((x) => fileProblem(x.f));
  const pick = (list: FileList | null) => setFiles([...(list || [])].map((f) => ({ f, lib: guessLibrary(f) })));
  const submit = async () => {
    let r: ImportResult = { ids: [], skipped: [], ledgers: [] };
    if (!(await run(async () => { r = await imp.send(kase.id, files, new FormData(), (left) => { setFiles(left); onDone(); }); }))) return;
    const ids = r.ids;
    toast(importNote(r));
    onDone();
    if (!ids.length) return onClose();
    if (!ai) return setFiled(ids);
    setFresh(await Promise.all(ids.map((id) => api(`/documents/${id}`))));
  };
  // After the details, the attachments of imported emails: where else they should show.
  const [filed, setFiled] = useState<number[] | null>(null);
  if (filed) return <ShowInLibrary ids={filed} onClose={onClose} onDone={() => { onDone(); onClose(); }} />;
  if (fresh) return <LibraryDetailsAi fresh docs={fresh} onClose={() => setFiled(fresh.map((d) => d.id))} onDone={() => { onDone(); setFiled(fresh.map((d) => d.id)); }} />;
  return (
    <>
    <Modal size="lg" title="Add documents" busy={!!busy} onClose={onClose}
      description={<>Drop everything you have: emails (.eml, or drag them straight out of Outlook), contracts and letters (PDF or text), reports and photos, the ledger (CSV), or a .zip of them (its files go to the library you choose for it). Up to 50 MB per file.{ai && " After import the AI checks where each belongs and fills in the title, date and parties; you confirm."}</>}
      onSubmit={(e) => { e.preventDefault(); submit(); }}
      footer={<><Button type="button" variant="secondary" disabled={!!busy} onClick={onClose}>Cancel</Button><Button loading={!!busy} disabled={!files.length || bad.length > 0}>{busy ? "Importing…" : `Import ${files.length > 1 ? `${files.length} files` : "file"}`}</Button></>}>
      <ErrorBox msg={err} />
      <label className={`dropzone ${files.length ? "has-files" : ""} ${over ? "over" : ""}`} {...dragOn}>
        <Upload size={20} />
        <span className="dz-main">{files.length ? `${files.length} ${files.length === 1 ? "file" : "files"} selected` : "Choose files or drop them here"}</span>
        <span className="dz-sub">{files.length ? "Click to choose again" : "Any mix of files at once."}</span>
        <input type="file" multiple accept=".eml,.msg,.pdf,.docx,.xlsx,.txt,.csv,.png,.jpg,.jpeg,.zip" onChange={(e) => pick(e.target.files)} />
      </label>
      {files.length > 0 && <ul className="droplist">
        {files.map((x, i) => (
          <li key={i}>
            <span className="dl-name">{x.f.name}</span>
            {!fileProblem(x.f)
              ? <select aria-label={`Library for ${x.f.name}`} value={x.lib} onChange={(e) => setFiles(files.map((y, j) => j === i ? { ...y, lib: e.target.value } : y))}>
                  {Object.entries(LIBS).filter(([k]) => k !== "strategy").map(([k, v]) => <option key={k} value={k}>{v as string}</option>)}
                </select>
              : <span className="warn-text small"><Alert size={13} /> {fileProblem(x.f)}</span>}
            <button type="button" className="iconbtn sm" aria-label={`Remove ${x.f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X size={14} /></button>
          </li>
        ))}
      </ul>}
      {busy && imp.status}
    </Modal>
    {imp.modal}
    </>
  );
}

/** The chosen files, each with the reason it is refused (if any) and a way to drop it from the list. */
function FileList({ files, problem, onRemove }: { files: File[]; problem: (f: File) => string | null; onRemove: (i: number) => void }) {
  if (!files.length) return null;
  return <ul className="droplist">
    {files.map((f, i) => (
      <li key={i}>
        <span className="dl-name">{f.name}</span>
        {problem(f) ? <span className="warn-text small"><Alert size={13} /> {problem(f)}</span> : <span className="muted small">{Math.max(1, Math.round(f.size / 1024))} KB</span>}
        <button type="button" className="iconbtn sm" aria-label={`Remove ${f.name}`} onClick={() => onRemove(i)}><X size={14} /></button>
      </li>
    ))}
  </ul>;
}

/* ------------------------------------------------------------------ document viewer + evidence extraction */

// A selection is a passage of text (start..end) or, on a page image, an area (region).
type Sel = { page: number; start: number; end: number; extract: string; page_label: string; region?: Region };

function offsetWithin(container: Node, node: Node, off: number) {
  const r = document.createRange();
  r.setStart(container, 0);
  r.setEnd(node, off);
  return r.toString().length;
}

/** One document. Keyed by id: opening another document (an attachment, a thread email) starts afresh instead of
 *  keeping the previous one on screen while it loads, or when it fails to load. */
export function DocumentView() {
  const { id } = useParams();
  return <DocumentPage key={id} />;
}

function DocumentPage() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const focusEv = Number(sp.get("ev") || 0);
  const { kase, reload: reloadCase } = useCase();
  const [doc, reload, loadErr] = useLoad<any>(() => api(`/documents/${id}`), [id]);
  // Scanned pages are read (OCR) in the background after import: check again until they are done.
  const ocrPending = !!doc?.pages?.some((p: any) => p.meta?.ocr === "pending");
  useEffect(() => {
    if (!ocrPending) return;
    const t = window.setInterval(reload, 8000);
    return () => window.clearInterval(t);
  }, [ocrPending, reload]);
  const [sel, setSel] = useState<Sel | null>(null);
  const [explanation, setExplanation] = useState("");
  const [clause, setClause] = useState("");
  const [links, setLinks] = useState<LinkDraft[]>([]);
  const [err, setErr] = useState("");
  // A text selection first offers a choice (Mark as important / Save as evidence); the evidence form opens only on the second.
  const [choosing, setChoosing] = useState(false);
  const [fromHl, setFromHl] = useState<number | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const write = canWrite(kase.role);
  const ai = useAiOn() && write;
  const nav = useNavigate();
  const trash = useTrash();
  const del = async () => {
    const n = doc.evidence.length;
    const body = <>All {doc.versions.length > 1 ? `${doc.versions.length} versions` : "versions"} and attachments go too{n ? <>, with the {n} evidence {n === 1 ? "item" : "items"} taken from it</> : null}. You can restore it from the Trash of this case.</>;
    if (await trash(`/documents/${doc.id}`, "this document", body)) { reloadCase(); nav(`/cases/${kase.id}/library/${doc.library}`); }
  };
  const confirm = useConfirm();
  const toast = useToast();
  // Read again: scanned pages (OCR) and tables (each row on one line); pages with evidence or important passages keep their text.
  const readText = async () => {
    try { await api(`/documents/${doc.id}/ocr-again`, { method: "POST", body: {} }); toast("The text of this file can now be searched and quoted."); reload(); }
    catch (e: any) { toast(e.message, "bad"); }
  };
  const ocrAgain = async () => {
    const ok = await confirm({
      title: "Read this document again?",
      body: <>Scanned pages are read again from the image, and tables are read again so each label stays on the row of its amounts. Ordinary text pages are not touched. Pages with evidence or important passages keep their text, so those stay where they are. Scanned pages take a few seconds each in the background.</>,
      confirmLabel: "Read again",
    });
    if (!ok) return;
    try {
      const r = await api(`/documents/${doc.id}/ocr-again`, { method: "POST", body: {} });
      const said = [r.tables ? `${r.tables} ${r.tables === 1 ? "table page" : "table pages"} read again` : "", r.queued ? `reading ${r.queued} scanned ${r.queued === 1 ? "page" : "pages"}, they fill in by themselves` : ""].filter(Boolean).join("; ");
      toast(said.charAt(0).toUpperCase() + said.slice(1) + (r.kept ? `. ${r.kept} with evidence or important passages kept.` : "."));
      reload();
    } catch (e: any) { toast(e.message); }
  };
  const [aiOpen, setAiOpen] = useState<"" | "details" | "rows">("");
  const [showIn, setShowIn] = useState(false);
  const aiRead = useAiOn();
  const viewer = useRef<HTMLDivElement>(null);
  const isPdf = doc?.kind === "pdf";

  // Pages render as they come into view; a page someone jumps to (or a match in it) is drawn first.
  const [force, setForce] = useState<Set<number>>(() => new Set());
  const draw = (n: number) => setForce((f) => (f.has(n) ? f : new Set(f).add(n)));
  const [current, setCurrent] = useState(1);
  const jump = useRef(0);
  // The reader's own scrolling wins over a jump still settling.
  useEffect(() => {
    const stop = () => { jump.current++; };
    const keys = (e: KeyboardEvent) => { if (["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(e.key) && !(e.target as HTMLElement)?.closest?.("input, select, textarea, [role=menu]")) stop(); };
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchmove", stop, { passive: true });
    window.addEventListener("keydown", keys);
    return () => { window.removeEventListener("wheel", stop); window.removeEventListener("touchmove", stop); window.removeEventListener("keydown", keys); };
  }, []);
  /** Draws page n if needed, then scrolls to it (or to the element `sel` inside it). */
  const goTo = (n: number, sel?: string, block: ScrollLogicalPosition = "start", flash = true) => {
    draw(n);
    // Pages above the target draw as the view passes them and change height, so the jump repeats until the target holds still.
    const me = ++jump.current;
    let tries = 0, still = 0, last = NaN, flashed = false;
    const settle = () => {
      if (me !== jump.current) return;
      const el = (sel && document.querySelector<HTMLElement>(sel)) || pageElement(doc.pages, isPdf, n);
      if (el) {
        const top = el.getBoundingClientRect().top;
        still = Math.abs(top - last) < 1 ? still + 1 : 0;
        last = top;
        if (still === 0) el.scrollIntoView({ block: sel ? "center" : block });
        if (sel && flash && !flashed) { flashed = true; el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
      }
      if (still < 4 && ++tries < 40) requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  };

  // Find in document: every match is counted, the current one is drawn and brought into view.
  const [query, setQuery] = useState("");
  const [cur, setCur] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => (doc ? findHits(doc.pages, doc.kind === "pdf", query) : []), [doc, query]);
  useEffect(() => { setCur(0); }, [query]);
  // No flash here: stepping through matches is a keyboard action, and the current match is already solid amber.
  useEffect(() => { if (hits[cur]) goTo(hits[cur].page, `[data-hit="${cur}"]`, "center", false); }, [hits, cur]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = (d: 1 | -1) => hits.length && setCur((c) => (c + d + hits.length) % hits.length);
  // Ctrl/Cmd+F searches the whole document here: the browser's own find cannot see pages not drawn yet.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && !document.querySelector("dialog[open]")) { e.preventDefault(); findInput.current?.focus(); findInput.current?.select(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!doc || !focusEv) return;
    const ev = doc.evidence.find((e: any) => e.id === focusEv);
    if (ev?.location?.region && isPdf) showArea(ev.location.page);
    if (ev?.location?.page) goTo(ev.location.page, `#ev-${focusEv}`);
    else document.getElementById(`ev-${focusEv}`)?.scrollIntoView({ block: "center" });
  }, [doc?.id, focusEv]); // eslint-disable-line react-hooks/exhaustive-deps

  // A summary by AI, only when asked for: shown as a suggestion with links to pages, never saved.
  const [summary, setSummary] = useState<{ busy?: boolean; points?: any[]; err?: string } | null>(null);
  // Passages the AI found for a claim; with the summary's quotes they are marked on the pages while shown.
  const [found, setFound] = useState<any[]>([]);
  // ?page=3&at=120-240 (an answer's source, a chronology event): open at that page with the quoted words marked.
  const at = sp.get("at")?.match(/^(\d+)-(\d+)$/), atPage = Number(sp.get("page")) || 0;
  const aiMarks = useMemo<AiMark[]>(() => [
    ...(summary?.points ?? []).map((p, i) => ({ page: p.page, start: p.start, end: p.end, k: `s${i}` })),
    ...found.map((p, i) => ({ page: p.page, start: p.start, end: p.end, k: `p${i}` })),
    ...(at && atPage ? [{ page: atPage, start: Number(at[1]), end: Number(at[2]), k: "src" }] : []),
  ], [summary, found, sp]);
  useEffect(() => { if (doc && atPage && !focusEv) goTo(atPage, at ? '[data-ai~="src"]' : undefined); }, [doc?.id, atPage, sp.get("at")]); // eslint-disable-line react-hooks/exhaustive-deps
  const narrow = useNarrow();
  const summarise = async () => {
    setSummary({ busy: true });
    requestAnimationFrame(() => document.getElementById("doc-summary")?.scrollIntoView({ block: "nearest" }));
    try { const r = await api(`/documents/${doc.id}/ai-summary`, { method: "POST", body: {} }); setSummary({ points: r.points }); }
    catch (e: any) { setSummary({ err: e.message }); }
  };
  const [selRange, setSelRange] = useState<Range | null>(null);
  // How a PDF's pages show: all Page image (the original as it looks, with its words selectable and searchable on
  // it), all Text, or Auto (text, except the pages below). Page image by default; Text on screens under 640px,
  // where a whole page is too small to read. Remembered for each document on this browser.
  const viewKey = `dp-doc-pages-${id}`;
  const [view, setViewState] = useState<"auto" | "text" | "image">(() => {
    const v = localStorage.getItem(viewKey);
    return v === "text" || v === "auto" || v === "image" ? v : window.matchMedia("(max-width: 639px)").matches ? "text" : "image";
  });
  // A page the user switched with its own button (Show text / Select area) keeps that choice.
  const [own, setOwn] = useState<Record<number, boolean>>({});
  // Pages whose image is turned to stand upright (sideways or upside down as stored), as they are checked.
  const [turned, setTurned] = useState<Set<number>>(() => new Set());
  const onTurn = (n: number, t: number) => { if (t) setTurned((s) => (s.has(n) ? s : new Set(s).add(n))); };
  const setView = (v: "auto" | "text" | "image") => {
    setViewState(v); setOwn({});
    try { localStorage.setItem(viewKey, v); } catch { /* private mode: not remembered */ }
  };
  // In Auto a page opens as its image when its text reads badly as text: it lies sideways, it is a table, or it
  // has areas marked on it. Every other page shows its text.
  const areaPages = useMemo(() => new Set<number>(doc?.kind !== "pdf" ? [] : doc.pages.map((p: any) => p.n).filter((n: number) => {
    if (n in own) return own[n];
    if (view !== "auto") return view === "image";
    const p = doc.pages.find((x: any) => x.n === n);
    return turned.has(n) || p?.meta?.layout === "table" || areaMarks(doc, n).length > 0;
  })), [doc, view, own, turned]);
  const toggleArea = (n: number) => setOwn((o) => ({ ...o, [n]: !areaPages.has(n) }));
  const showArea = (n: number) => { if (!areaPages.has(n)) setOwn((o) => ({ ...o, [n]: true })); };
  const [ocr, setOcr] = useState<{ busy?: boolean; text: string }>({ text: "" });
  const onPick = (page: number, region: Region) => {
    window.getSelection()?.removeAllRanges();
    setSel({ page, start: 0, end: 0, extract: "", page_label: doc.kind === "pdf" ? `Area of page ${page}` : "Area of the image", region });
    // The action popover sits next to the chosen box, like it does next to selected words.
    setSelRange({ getBoundingClientRect: () => document.getElementById(AREA_SEL)?.getBoundingClientRect() ?? new DOMRect() } as Range);
    setChoosing(true); setFromHl(null); setSaved(""); setErr("");
    const task = claimTask(kase.id);
    if (task && !links.length) setLinks([{ claim_id: task.claimId, point: "", relation: "supports" }]);
  };

  const onMouseUp = () => {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return;
    const r = s.getRangeAt(0);
    const pageEl = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest("[data-page]") as HTMLElement | null;
    const a = pageEl(r.startContainer), b = pageEl(r.endContainer);
    if (!a || a !== b) { setErr("Select text within a single page or message part."); return; }
    // On a page image the selection covers words of its text layer, each tied to its place in the page text.
    const span = a.dataset.layer !== undefined ? layerSpan(a, r) : { start: offsetWithin(a, r.startContainer, r.startOffset), end: offsetWithin(a, r.endContainer, r.endOffset) };
    if (!span) return;
    const { start, end } = span;
    const page = doc.pages.find((p: any) => p.n === Number(a.dataset.page));
    setErr("");
    setSel({ page: page.n, start, end, extract: page.text.slice(start, end), page_label: page.label });
    setSelRange(r.cloneRange());
    setChoosing(true); setFromHl(null); setSaved("");
    // Arriving from a claim: that claim is already chosen in the link list.
    const task = claimTask(kase.id);
    if (task && !links.length) setLinks([{ claim_id: task.claimId, point: "", relation: "supports" }]);
    setClause("");
  };

  // Touch screens select by long-press and handles, with no mouseup: pick the selection up when it settles.
  const pickSel = useRef(onMouseUp);
  pickSel.current = onMouseUp;
  useEffect(() => {
    if (!write) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const s = window.getSelection();
        if (s && !s.isCollapsed && s.rangeCount && viewer.current?.contains(s.getRangeAt(0).commonAncestorContainer)) pickSel.current();
      }, 400);
    };
    document.addEventListener("selectionchange", settle);
    return () => { clearTimeout(t); document.removeEventListener("selectionchange", settle); };
  }, [write]);

  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState("");
  const save = async (body: any) => {
    setSaving(true);
    try {
      const r = await api(`/cases/${kase.id}/evidence`, { body: { document_id: doc.id, explanation, links: links.filter((l) => l.claim_id), ...body } });
      clearSel(); setExplanation(""); setLinks([]); setErr(""); setSaved(r.ref ? `${r.ref} saved.` : "Evidence saved."); reload(); reloadCase();
    } catch (e: any) { setErr(e.message); }
    setSaving(false);
  };
  const clearSel = () => { setSel(null); setChoosing(false); setFromHl(null); setSelRange(null); setOcr({ text: "" }); window.getSelection()?.removeAllRanges(); };
  const markImportant = async () => {
    if (!sel) return;
    setSaving(true);
    try {
      await api(`/documents/${doc.id}/highlights`, { body: sel.region ? { page: sel.page, region: sel.region } : { page: sel.page, start: sel.start, end: sel.end, extract: sel.extract } });
      clearSel(); setErr(""); setSaved("Marked as important."); reload();
    } catch (e: any) { setErr(e.message); }
    setSaving(false);
  };
  const toEvidence = () => {
    // The chosen box's shape on screen: the crop in the form keeps it while it loads, so the form does not jump.
    const box = document.getElementById(AREA_SEL)?.getBoundingClientRect();
    if (box && box.height > 0) setCropShape(box.width / box.height);
    setChoosing(false); setSelRange(null); setExplanation(""); setClause("");
  };
  const [cropShape, setCropShape] = useState<number | null>(null);
  const [cropIn, setCropIn] = useState(false);
  useEffect(() => { setCropIn(false); if (!sel?.region) setCropShape(null); }, [sel]);
  const makeEvidence = (h: any) => {
    if (h.region) setSel({ page: h.page, start: 0, end: 0, extract: "", page_label: doc.kind === "pdf" ? `Area of page ${h.page}` : "Area of the image", region: h.region });
    else setSel({ page: h.page, start: h.start, end: h.end, extract: h.extract, page_label: doc.pages.find((x: any) => x.n === h.page)?.label ?? `Page ${h.page}` });
    setCropShape(null); setChoosing(false); setFromHl(h.id); setExplanation(""); setClause(""); setLinks([]); setSaved(""); setErr("");
  };
  const removeHighlight = async (h: any) => {
    try { await api(`/highlights/${h.id}`, { method: "DELETE" }); setSaved("Important passage removed."); setErr(""); reload(); } catch (e: any) { setErr(e.message); }
  };
  const jumpTo = (h: any) => {
    if (h.region && doc.kind === "pdf") showArea(h.page);
    goTo(h.page, `[data-hl~="${h.id}"]`);
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-hl~="${h.id}"]`)?.focus({ preventScroll: true })));
  };
  // Opening the evidence form (from the choice or from an important passage) brings it into view, with the cursor in it.
  useEffect(() => {
    if (!sel || choosing || !formRef.current) return;
    // Glides to a form that is close by; one far below the document (narrow screens) is reached at once, since a
    // long glide over many pages reads as slow. Never glides with reduced motion.
    const near = Math.abs(formRef.current.getBoundingClientRect().top) < innerHeight * 1.5;
    const glide = near && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    formRef.current.scrollIntoView({ block: "nearest", behavior: glide ? "smooth" : "auto" });
    formRef.current.querySelector<HTMLElement>("textarea")?.focus({ preventScroll: true });
  }, [sel, choosing]);
  // The evidence form for an area reads its text (OCR) once, as an optional caption the user can change or clear.
  const areaKey = sel?.region && !choosing ? `${sel.page}:${JSON.stringify(sel.region)}` : "";
  useEffect(() => {
    if (!areaKey || !sel?.region) return;
    let live = true;
    setOcr({ busy: true, text: "" });
    api(`/documents/${doc.id}/area-text`, { body: { page: sel.page, region: sel.region } })
      .then((r) => live && setOcr({ text: r.text || "" }), () => live && setOcr({ text: "" }));
    return () => { live = false; };
  }, [areaKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Escape drops the current selection or form.
  useEffect(() => {
    if (!sel || choosing) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) clearSel(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sel, choosing]);
  const patch = async (b: any) => {
    try { await api(`/documents/${doc.id}`, { method: "PATCH", body: b }); reload(); } catch (e: any) { setErr(e.message); }
  };

  if (!doc && loadErr) return <div className="pad"><Link className="backlink" to={`/cases/${kase.id}/library/correspondence`}><ArrowLeft size={14} />Correspondence</Link><ErrorBox msg={`This document could not be opened: ${loadErr}`} /></div>;
  if (!doc) return <PageSkeleton kind="doc" />;
  const latest = doc.versions[doc.versions.length - 1];
  const reviewed = doc.review_status === "reviewed";
  const hasText = doc.pages.some((p: any) => p.text?.trim());
  const textual = doc.kind !== "image" && doc.kind !== "csv";
  const rail = isPdf && doc.pages.length > 1;
  const original = fileUrl(`/documents/${doc.id}/file`);
  // One main action (finish reading: Mark reviewed; for readers, Open original); everything else sits in the ⋯ menu.
  const menu: MenuItem[] = [
    ...(write ? [{ label: "Open original", href: original, icon: <External size={15} /> }] : []),
    ...(aiRead && textual && hasText ? [{ label: "Summarise with AI", icon: <Sparkle size={15} />, onSelect: summarise }] : []),
    ...(ai && textual ? [{ label: "Fill in details with AI", icon: <Sparkle size={15} />, onSelect: () => setAiOpen("details") }] : []),
    ...(ai && doc.kind === "csv" && doc.transactions.length > 0 ? [{ label: "Sort the rows with AI", icon: <Sparkle size={15} />, onSelect: () => setAiOpen("rows") }] : []),
    ...(write ? [
      { label: doc.important ? "Remove the star" : "Star this document", icon: <Star size={15} filled={!!doc.important} />, onSelect: () => patch({ important: !doc.important }) },
      ...(doc.original_only ? [{ label: "Read the text of this file", icon: <ScanText size={15} />, onSelect: readText }] : []),
      ...(isPdf && !ocrPending ? [{ label: "Read again", icon: <ScanText size={15} />, onSelect: ocrAgain }] : []),
      ...(!(doc.parent && /\.zip$/i.test(doc.title)) ? [{ label: "Show in library", icon: <FileText size={15} />, onSelect: () => setShowIn(true) }] : []),
      doc.review_status === "in_review"
        ? { label: "Mark unreviewed", icon: <PenLine size={15} />, onSelect: () => patch({ review_status: "unreviewed" }) }
        : { label: "Mark in review", icon: <PenLine size={15} />, onSelect: () => patch({ review_status: "in_review" }) },
      "sep" as const,
      { label: "Delete document", icon: <Trash size={15} />, danger: true, onSelect: del },
    ] : []),
  ];
  const summaryCard = summary && <DocSummary state={summary} onClose={() => setSummary(null)}
    pageLabel={(n) => doc.pages.find((x: any) => x.n === n)?.label ?? `Page ${n}`} onGo={(i) => goTo(summary.points![i].page, `[data-ai~="s${i}"]`)} />;
  return (
    <div className={`docview ${rail ? "has-rail" : ""}`}>
      {rail && <PageRail docId={doc.id} pages={doc.pages} current={current} onJump={(n) => goTo(n)} />}
      <div className="docpane">
        <Link className="backlink" to={`/cases/${kase.id}/library/${doc.library}`}><ArrowLeft size={14} />{LIBS[doc.library]}</Link>
        <div className="pagetitle">
          <div>
            <h1>{shortTitle(doc)}{missingDetails(doc) && <span className="missing-tag">Details missing</span>}</h1>
            {/* One compact line: what it is, which version, when and between whom, and the reader's own marks. */}
            <p className="muted docmeta">
              <span>{label(doc.kind)}{doc.parent_id ? " attachment" : ""} · {doc.version_label}{doc.versions.length > 1 ? ` of ${doc.versions.length} versions` : ""}{isPdf ? ` · ${doc.pages.length} ${doc.pages.length === 1 ? "page" : "pages"}` : ""}</span>
              <span>{doc.doc_date ? fmtDate(doc.doc_date) : <i>No date</i>}</span>
              {doc.parties.length > 0 && <span className="docmeta-parties">{doc.parties.join(", ")}</span>}
              {doc.also_library && <span className="docmeta-flag">Also in <Link to={`/cases/${kase.id}/library/${doc.also_library}`}>{LIBS[doc.also_library]}</Link></span>}
              {!!doc.important && <span className="docmeta-flag"><Star size={13} filled /> Starred</span>}
              {doc.review_status !== "unreviewed" && <span className="docmeta-flag">{reviewed ? <><Check size={13} /> Reviewed</> : "In review"}</span>}
            </p>
          </div>
          <div className="row gap nowrap doc-actions">
            {write
              ? <Button variant={reviewed ? "secondary" : "primary"} icon={<Check size={15} />} aria-pressed={reviewed} onClick={() => patch({ review_status: reviewed ? "unreviewed" : "reviewed" })}>{reviewed ? "Reviewed" : "Mark reviewed"}</Button>
              : <a className="btn" href={original} target="_blank" rel="noreferrer"><External size={14} />Open original</a>}
            {menu.length > 0 && <Menu items={menu} label="More actions for this document" />}
          </div>
        </div>
        {latest.id !== doc.id && <div className="notice small"><Alert size={14} /> You are viewing an older version. <Link to={`/cases/${kase.id}/documents/${latest.id}`}>Open the latest version ({latest.version_label})</Link></div>}
        {/* From and To are in the Message header below, so they are not repeated here; a forward shows its original's. */}
        {doc.forwarded && <ForwardedHeader f={doc.forwarded} />}
        {(doc.parent || doc.versions.length > 1 || doc.thread.length > 1) && <dl className="dl meta">
          {doc.parent && <><dt>Attached to</dt><dd><Link to={`/cases/${kase.id}/documents/${doc.parent.id}`}>{doc.parent.title}</Link></dd></>}
          {doc.versions.length > 1 && <><dt>Versions</dt><dd className="chips">{doc.versions.map((v: any) => <Link key={v.id} to={`/cases/${kase.id}/documents/${v.id}`} className={`chip ${v.id === doc.id ? "on" : ""}`}>{v.version_label}</Link>)}</dd></>}
          {doc.thread.length > 1 && <><dt>Email thread</dt><dd className="stack">{doc.thread.map((t: any) => t.id === doc.id ? <span key={t.id} className="cur">{t.title} (this message)</span> : <Link key={t.id} to={`/cases/${kase.id}/documents/${t.id}`}>{t.title}</Link>)}</dd></>}
        </dl>}
        {doc.attachments.length > 0 && <AttachmentList caseId={kase.id} emailId={doc.id} items={doc.attachments} />}
        {doc.zip && <UnpackZip doc={doc} write={write} onDone={() => { reload(); reloadCase(); }} />}

        {showIn && <ShowInLibrary ids={[doc.id]} manual onClose={() => setShowIn(false)} onDone={() => { setShowIn(false); reload(); reloadCase(); }} />}
        {aiOpen === "details" && <DocDetailsAi doc={doc} onClose={() => setAiOpen("")} onDone={() => { setAiOpen(""); reload(); reloadCase(); }} />}
        {aiOpen === "rows" && <CategoriesAi doc={doc} onClose={() => setAiOpen("")} onDone={() => { setAiOpen(""); reload(); reloadCase(); }} />}

        {doc.kind === "image" && (
          <div>
            {write && <p className="area-hint small muted">Drag over the image to choose an area, or use the whole image.</p>}
            <AreaPicker src={fileUrl(`/documents/${doc.id}/file`)} alt={doc.title} marks={areaMarks(doc, 1)} picking={write}
              selected={sel?.region ? sel.region : null} onPick={(r) => onPick(1, r)} />
            {write && <button className="mt" onClick={() => onPick(1, { x: 0, y: 0, w: 1, h: 1 })}>Use the whole image</button>}
          </div>
        )}
        {doc.kind === "csv" && (
          <table className="tbl small">
            <thead><tr><th>Row</th><th>Date</th><th>Reference</th><th>Description</th><th>Category</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>{doc.transactions.map((t: any) => {
              const ev = doc.evidence.find((e: any) => e.location.row === t.row_no);
              return (
                <tr key={t.id} id={ev ? `ev-${ev.id}` : undefined} className={ev ? "hl-row" : ""}>
                  <td>{t.row_no}</td><td>{t.tx_date}</td><td>{t.reference}</td><td>{t.description}</td><td>{cat(t.category)}</td><td className="num">{money(t.amount)}</td>
                  <td>{ev ? <span className="evtag">{ev.ref}</span> : write && <button className="link" onClick={() => setSel({ page: 1, start: 0, end: 0, extract: `${t.tx_date} | ${t.reference} | ${t.description} | ${t.category} | ${t.amount.toFixed(2)}`, page_label: `Row ${t.row_no}`, row: t.row_no } as any)}>Extract row</button>}</td>
                </tr>);
            })}</tbody>
          </table>
        )}
        {summary && narrow && summaryCard}
        {textual && <>
          <FindBar query={query} onQuery={setQuery} hits={hits.length} cur={cur} onStep={step} inputRef={findInput}
            pages={rail ? doc.pages : undefined} onJump={(n) => goTo(n)}>
            {doc.kind === "pdf" && <span className="docview-mode"><Segmented label="Show pages as" value={view} onChange={setView}
              options={[{ value: "image", label: "Page image" }, { value: "text", label: "Text" }, { value: "auto", label: "Auto" }]} />
              {view === "auto" && turned.size + doc.pages.filter((p: any) => p.meta?.layout === "table").length > 0 && <span className="small muted docview-note">Sideways pages, tables and marked areas show as images</span>}</span>}
          </FindBar>
          <div ref={viewer} onMouseUp={write ? onMouseUp : undefined}>
            <DocPages doc={doc} hits={hits} cur={cur} force={force} onPage={setCurrent} areaPages={areaPages} onAreaPage={toggleArea} onTurn={onTurn}
              picking={write} selected={sel?.region ? { page: sel.page, region: sel.region } : null} onPick={onPick} ai={aiMarks} />
          </div>
        </>}
        {sel && choosing && selRange && (
          <SelectionPopover range={selRange} onClose={clearSel}>
            <button type="button" className="ghost selpop-btn" disabled={saving} onClick={markImportant}><Star size={14} />Important</button>
            <button type="button" className="ghost selpop-btn main" disabled={saving} onClick={toEvidence}><PenLine size={14} />Save as evidence</button>
            <button type="button" className="ghost selpop-btn icon" aria-label="Cancel the selection" title="Cancel (Esc)" onClick={clearSel}><X size={14} /></button>
          </SelectionPopover>
        )}
      </div>

      <aside className="evpane" aria-label="Evidence">
        {saved && !sel && <div className="okmsg" role="status">{saved}</div>}
        {summary && !narrow && summaryCard}
        {sel && !choosing && (
          <div className="card extract" ref={formRef}>
            <div className="h3">New evidence item</div>
            {fromHl && <div className="small muted">From an important passage. Once saved, it shows as evidence.</div>}
            {sel.region
              ? <img className={`area-crop${cropIn ? " in" : ""}`} src={areaUrl(doc.id, sel.page, sel.region)} alt={`The chosen area, ${sel.page_label.toLowerCase()}`}
                  width={cropShape ? Math.round(cropShape * 1000) : undefined} height={cropShape ? 1000 : undefined}
                  onLoad={() => setCropIn(true)} onError={() => setCropIn(true)} />
              : <blockquote>{readI(sel.extract)}</blockquote>}
            <div className="small muted">Location: {sel.page_label}</div>
            {sel.region && <label className="block">OCR text <span className="opt">optional caption, read by machine: the image is the evidence</span>
              <textarea rows={3} value={ocr.text} disabled={ocr.busy} placeholder={ocr.busy ? "Reading the text in this area…" : "No text found. You can type a caption, or leave it empty."} onChange={(e) => setOcr({ text: e.target.value })} />
            </label>}
            {(doc.library === "contracts" || doc.library === "legal") && sel.end > sel.start && (
              <label className="block">Clause / provision <input value={clause} placeholder="auto-detected if blank" onChange={(e) => setClause(e.target.value)} /></label>
            )}
            <label className="block">What this evidence shows
              <textarea rows={3} value={explanation} placeholder="e.g. The Principal accepted the variation in writing" onChange={(e) => setExplanation(e.target.value)} />
            </label>
            <div className="h4">Link to claims <span className="opt">optional, can be added later</span></div>
            <LinkEditor claims={kase.claims} links={links} onChange={setLinks} />
            <div className="row gap mt">
              <button disabled={saving} onClick={() => save((sel as any).row ? { row: (sel as any).row } : sel.region ? { page: sel.page, region: sel.region, ocr: ocr.text.trim() || undefined, highlight_id: fromHl ?? undefined } : { page: sel.page, start: sel.start, end: sel.end, extract: sel.extract, clause: clause || undefined, highlight_id: fromHl ?? undefined })}>{saving ? "Saving…" : "Save evidence"}</button>
              <button className="secondary" onClick={clearSel}>Cancel</button>
            </div>
          </div>
        )}
        <ErrorBox msg={err} />
        {write && !sel && doc.kind !== "image" && doc.kind !== "csv" && kase.claims.length > 0 && <FindPassages doc={doc} claims={kase.claims} caseId={kase.id} onFound={setFound} onShow={(i, page) => goTo(page, `[data-ai~="p${i}"]`)}
          onUse={(p) => { setSel({ page: p.page, start: p.start, end: p.end, extract: p.extract, page_label: doc.pages.find((x: any) => x.n === p.page)?.label ?? `Page ${p.page}` }); setChoosing(false); setFromHl(null); setExplanation(p.why); setLinks([{ claim_id: p.claim_id, point: p.why, relation: p.relation as any }]); setClause(""); setSaved(""); }} />}
        {doc.highlights.length > 0 && <>
          <div className="h3 panehead">Important passages <span className="count">{doc.highlights.length}</span></div>
          <ul className="hllist">
            {doc.highlights.map((h: any) => (
              <li key={h.id} className="card hlcard">
                {h.region
                  ? <button className="ghost hl-jump" onClick={() => jumpTo(h)} aria-label={`Show the important area on page ${h.page}`}><img className="area-crop sm" src={areaUrl(doc.id, h.page, h.region)} alt="" loading="lazy" /></button>
                  : <button className="ghost hl-jump" onClick={() => jumpTo(h)} aria-label={`Show in the document: ${h.extract.slice(0, 80)}`}><blockquote className="clamp3">{readI(h.extract)}</blockquote></button>}
                <div className="row between gap ev-foot">
                  <span className="small muted">{doc.pages.find((x: any) => x.n === h.page)?.label ?? `Page ${h.page}`}</span>
                  {write && <span className="row gap">
                    <button className="link small" onClick={() => makeEvidence(h)}>Make evidence</button>
                    <button className="link small danger" onClick={() => removeHighlight(h)} aria-label={`Remove important passage: ${h.extract.slice(0, 60)}`}>Remove</button>
                  </span>}
                </div>
              </li>
            ))}
          </ul>
        </>}
        <div className="h3 panehead">Evidence from this document <span className="count">{doc.evidence.length}</span></div>
        {doc.evidence.map((e: any) => <EvidenceCard key={e.id} e={e} onChange={reload} />)}
        {!doc.evidence.length && !sel && (write && doc.kind !== "csv" && doc.kind !== "image" ? (
          <ol className="howto-steps">
            <li><span><b>Select</b> the words in the document that prove a point.</span></li>
            <li><span><b>Explain</b> what the passage shows, in one sentence.</span></li>
            <li><span><b>Link</b> it to the claim it supports or contradicts, then save.</span></li>
            <li className="howto-note"><span>Not sure yet? Choose <b>Mark as important</b> to mark it in blue and decide later.</span></li>
            {isPdf && <li className="howto-note"><span>A table, signature or picture? On the page image, drag a box around it, starting from a blank part of the page.</span></li>}
            {kase.claims.length === 0 && <li className="howto-note"><span>No claim yet. <Link to={`/cases/${kase.id}/claims`}>Add a claim</Link> and the AI can point out the passages for you.</span></li>}
          </ol>
        ) : <div className="empty small">{write ? (doc.kind === "csv" ? "Use Extract row in the table to turn a transaction into evidence." : "Drag over the image to choose an area, or use the whole image.") : "Nothing has been extracted from this document yet."}</div>)}
      </aside>
    </div>
  );
}

/** A quote with its lines as in the document. A long one starts short, so the next card stays in reach. */
function Quote({ text, lines = 9 }: { text: string; lines?: number }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLQuoteElement>(null);
  // Shortened only when it really is taller at this width, so a quote that fits never fades out.
  useLayoutEffect(() => { const el = box.current!; setLong(el.scrollHeight > parseFloat(getComputedStyle(el).fontSize) * 1.5 * (lines + 1.7)); }, [text, lines]);
  // A word broken at the end of a line keeps its hyphen but not the gap ("concen-trate").
  const full = flowText(text).replace(/([a-z])-\s([a-z])/g, "$1-$2");
  // The short form skips blank lines, so an email's header does not use up all of it.
  const shown = open ? full : full.replace(/\n\s*\n/g, "\n");
  return <>
    <blockquote ref={box} className={`quote${long && !open ? " short" : ""}`} style={long && !open ? { maxHeight: `${lines * 1.5}em` } : undefined}>{shown}</blockquote>
    {long && <button type="button" className="link small quote-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show the whole quote"}</button>}
  </>;
}

export function EvidenceCard({ e, onChange, compact, row }: {
  e: any; onChange: () => void; compact?: boolean;
  /** One row of the evidence register: source, quote and claims side by side. */
  row?: boolean;
}) {
  const { kase, reload: reloadCase } = useCase();
  const [adding, setAdding] = useState<LinkDraft[]>([]);
  const { busy, err, run } = useAction();
  const write = canWrite(kase.role);
  const confirm = useConfirm();
  const delLink = async (l: any) => { if (await confirm({ title: `Remove the link from ${e.ref} to ${l.claim_ref}?`, body: "The evidence item stays in the register; only this link is removed.", confirmLabel: "Remove link", tone: "danger" })) run(async () => { await api(`/links/${l.id}`, { method: "DELETE" }); onChange(); }); };
  const setRel = (id: number, relation: string) => run(async () => { await api(`/links/${id}`, { method: "PATCH", body: { relation } }); onChange(); });
  const ready = adding.filter((x) => x.claim_id);
  const trash = useTrash();
  const [editing, setEditing] = useState(false);
  const editor = editing && <EvidenceEdit e={e} onClose={() => setEditing(false)} onDone={() => { setEditing(false); onChange(); reloadCase(); }} />;
  const del = async () => { if (await trash(`/evidence/${e.id}`, `evidence ${e.ref}`, `${e.ref} and its links to claims leave the register and the claims. You can restore it from the Trash of this case.`)) { onChange(); reloadCase(); } };
  const quote = (e.location.region && e.document_id
    ? <figure className="ev-area">
        <img className="area-crop" src={areaUrl(e.document_id, e.location.page, e.location.region)} alt={`${e.ref}: image cut from ${e.source?.title ?? "the document"}${e.source?.kind === "pdf" ? `, page ${e.location.page}` : ""}`} loading="lazy" />
        {e.location.ocr && <figcaption className="small"><span className="ocr-tag" title={e.extract_fix != null ? "Text read by machine from the image and corrected by hand" : "Text read by machine from the image: check it against the image"}><ScanText size={12} />{e.extract_fix != null ? "OCR, corrected" : "OCR"}</span><span className="clamp3">{e.location.ocr}</span></figcaption>}
      </figure>
    : <><Quote text={e.extract} lines={row ? 5 : undefined} />
        {e.extract_fix != null && <details className="small"><summary>Corrected by hand. Show what the machine read</summary><blockquote className="quote">{readI(e.ocr_original)}</blockquote></details>}</>);
  const outdated = e.source?.newer_version_available && <div className="warn-text small"><Alert size={13} /> The source has a newer version. This item still cites {e.source.version_label || e.source.ref}.</div>;
  const links = e.links.length > 0 && <div className="links">
    {e.links.map((l: any) => (
      <div key={l.id} className="lnk">
        <Link to={`/cases/${kase.id}/claims/${l.claim_id}`} className="strong">{l.claim_ref}</Link>
        {write ? <select aria-label={`Relation to ${l.claim_ref}`} className={`rel ${l.relation}`} value={l.relation} onChange={(x) => setRel(l.id, x.target.value)}><option value="supports">Supports</option><option value="contradicts">Contradicts</option><option value="context">Context</option></select> : <span className={`rel ${l.relation}`}>{label(l.relation)}</span>}
        <span className="grow" />
        {write && <button className="iconbtn sm" onClick={() => delLink(l)} title="Remove link" aria-label={`Remove link to ${l.claim_ref}`}><X size={14} /></button>}
      </div>
    )).flatMap((row: any, i: number) => {
      // The link's note is shown only when it says something the explanation above does not.
      const l = e.links[i], note = (l.point || "").trim();
      return note && note !== (e.explanation || "").trim() ? [row, <div key={`n${l.id}`} className="lnk-note small">{note}</div>] : [row];
    })}
  </div>;
  const linkForm = adding.length > 0 && (
    <div className="addlinks">
      <LinkEditor claims={kase.claims} links={adding} onChange={setAdding} />
      <div className="row gap mt">
        <button disabled={busy || !ready.length} onClick={() => run(async () => { for (const l of ready) await api(`/evidence/${e.id}/links`, { body: l }); setAdding([]); onChange(); })}>{busy ? "Saving…" : "Save links"}</button>
        <button className="secondary" onClick={() => setAdding([])}>Cancel</button>
      </div>
    </div>
  );
  const addLink = write && !adding.length && kase.claims.length > 0 && <button className="link small addbtn" onClick={() => setAdding([{ claim_id: 0, point: "", relation: "supports" }])}><Plus size={13} />Link to a claim</button>;
  if (row) return (
    <li className="evrow" id={`card-ev-${e.id}`}>
      <div className="evrow-src"><Citation e={e} />{e.kind !== "passage" && <span className="kind">{label(e.kind)}</span>}</div>
      <div className="evrow-main">{e.explanation && <p className="evrow-shows">{e.explanation}</p>}{quote}{outdated}<ErrorBox msg={err} />{linkForm}</div>
      {kase.claims.length > 0 && <div className="evrow-claims">{links || <span className="muted small">Not linked to a claim</span>}{addLink}</div>}
      {write && <div className="evrow-menu"><Menu label={`Actions for ${e.ref}`} items={[{ label: "Edit", icon: <PenLine size={15} />, onSelect: () => setEditing(true) }, { label: "Delete", icon: <Trash size={15} />, danger: true, onSelect: del }]} /></div>}
      {editor}
    </li>
  );
  return (
    <div className="card ev" id={compact ? undefined : `card-ev-${e.id}`}>
      <div className="row between gap"><Citation e={e} /><span className="kind">{label(e.kind)}</span></div>
      {!compact && quote}
      {e.explanation && <div className="small shows">{e.explanation}</div>}
      {outdated}
      {links}
      <ErrorBox msg={err} />
      {write && (linkForm || <div className="row between ev-foot">{addLink || <span />}<span className="row gap"><button className="link small" aria-label={`Edit evidence ${e.ref}`} onClick={() => setEditing(true)}>Edit</button><button className="link small danger" aria-label={`Delete evidence ${e.ref}`} onClick={del}>Delete</button></span></div>)}
      {editor}
    </div>
  );
}

/** Edit what an evidence item shows, and correct its text when a machine read it from an image. The quote itself is never edited otherwise. */
function EvidenceEdit({ e, onClose, onDone }: { e: any; onClose: () => void; onDone: () => void }) {
  const read = e.location.region ? e.location.ocr ?? "" : e.extract;
  const [shows, setShows] = useState<string>(e.explanation ?? "");
  const [words, setWords] = useState<string>(read);
  const { busy, err, run } = useAction();
  const save = async () => {
    if (await run(() => api(`/evidence/${e.id}`, { method: "PATCH", body: { explanation: shows.trim(), ...(e.from_ocr && words !== read ? { extract_fix: words } : {}) } }))) onDone();
  };
  return (
    <Modal title={`Edit ${e.ref}`} description="An approved claim that uses this evidence has to be read and approved again before the next dispute pack." busy={busy} onClose={onClose} onSubmit={save}
      footer={<><Button variant="secondary" type="button" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Save changes</Button></>}>
      <ErrorBox msg={err} />
      <Field label="What this evidence shows" optional><Textarea rows={3} value={shows} onChange={(x) => setShows(x.target.value)} /></Field>
      {e.from_ocr && <Field label="Text read from the image" hint="Correct only what the machine misread, so it says what the page says. What it first read is kept, and the pack says the text was corrected.">
        <Textarea rows={6} value={words} onChange={(x) => setWords(x.target.value)} /></Field>}
    </Modal>
  );
}

/** A clickable citation that opens the original at the cited location. */
export function Citation({ e }: { e: any }) {
  const { kase } = useCase();
  const to = e.report_id ? `/cases/${kase.id}/reports/${e.report_id}?key=${e.location.key || ""}` : `/cases/${kase.id}/documents/${e.document_id}?ev=${e.id}`;
  return <Link to={to} className="cite" title="Open the original at this location"><b>{e.ref}</b> <span className="small">{e.citation.replace(/^EV-\d+: /, "")}</span></Link>;
}

/** Lets the AI (or, offline, a word match) point out passages for a claim, so the user does not have to read the whole document. */
/** The AI's summary of one document: only when asked for, each point linked to the page it quotes. Nothing is saved. */
function DocSummary({ state, onClose, onGo, pageLabel }: {
  state: { busy?: boolean; points?: any[]; err?: string }; onClose: () => void;
  onGo: (i: number) => void; pageLabel: (n: number) => string;
}) {
  return (
    <div className="card sumcard" id="doc-summary" aria-busy={state.busy || undefined}>
      <div className="row between gap">
        <div className="h3">Summary by AI <span className="sugg-tag">Suggestion</span></div>
        <button type="button" className="iconbtn sm" aria-label="Close the summary" onClick={onClose}><X size={14} /></button>
      </div>
      {state.busy && <SkeletonLines lines={4} label="Summarising" />}
      {state.err && <ErrorBox msg={state.err} />}
      {state.points && (state.points.length
        ? <>
            <ol className="sumlist">
              {state.points.map((pt, i) => (
                <li key={i}>
                  <span>{pt.text}</span>
                  <button type="button" className="link small" onClick={() => onGo(i)} title={`"${pt.extract}"`}>{pageLabel(pt.page)}</button>
                </li>
              ))}
            </ol>
            <p className="small muted">Written by AI from the text. Open each page to check the point before you rely on it; nothing here is saved.</p>
          </>
        : <p className="small muted">The AI found no points it could tie to words on the pages.</p>)}
    </div>
  );
}

function FindPassages({ doc, claims, caseId, onUse, onFound, onShow }: {
  doc: any; claims: any[]; caseId: number; onUse: (p: any) => void; onFound: (ps: any[]) => void; onShow: (i: number, page: number) => void;
}) {
  const task = claimTask(caseId);
  const [claimId, setClaimId] = useState<number>(task?.claimId ?? claims[0].id);
  const [res, setRes] = useState<{ claim_id: number; engine: string; passages: any[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // The marks on the pages go with this list.
  useEffect(() => () => onFound([]), []); // eslint-disable-line react-hooks/exhaustive-deps
  const ai = useAiOn();
  const taken = (p: any) => doc.evidence.some((e: any) => e.location.page === p.page && e.location.start < p.end && e.location.end > p.start);
  const find = async () => {
    setBusy(true); setErr("");
    try { const r = await api(`/documents/${doc.id}/suggest`, { body: { claim_id: claimId } }); setRes({ ...r, claim_id: claimId }); onFound(r.passages); }
    catch (x: any) { setErr(x.message); }
    setBusy(false);
  };
  const ref = claims.find((c) => c.id === claimId)?.ref;
  return (
    <div className="card finder">
      <div className="h3 nomb">Find passages automatically</div>
      <p className="small muted nomt">{ai ? "The AI reads this document and points out the parts about a claim." : "Points out the parts of this document that share words with a claim, without AI."} You check each one before saving.</p>
      <label>For which claim?
        <select value={claimId} onChange={(e) => { setClaimId(Number(e.target.value)); setRes(null); onFound([]); }}>{claims.map((c) => <option key={c.id} value={c.id}>{c.ref} · {c.title}</option>)}</select>
      </label>
      <button disabled={busy} onClick={find}>{busy ? "Reading the document…" : "Find passages"}</button>
      <ErrorBox msg={err} />
      {res && (res.passages.length ? (
        <ol className="finds">
          {res.passages.map((p, i) => (
            <li key={i}>
              <blockquote>{p.extract.length > 320 ? p.extract.slice(0, 320) + "…" : p.extract}</blockquote>
              <div className="small">{p.why}</div>
              <div className="row between gap mt-s"><span className="small muted"><button type="button" className="link small" onClick={() => onShow(i, p.page)}>Page {p.page}</button> · <span className={`rel ${p.relation}`}>{label(p.relation)}</span></span>
                {taken(p) ? <span className="small muted">Already saved</span> : <button className="secondary sm" onClick={() => { onUse({ ...p, claim_id: res.claim_id }); onShow(i, p.page); }}>Use this</button>}
              </div>
            </li>
          ))}
        </ol>
      ) : <div className="small muted mt">Nothing in this document seems to be about {ref}. Try another document, or select a passage yourself.</div>)}
      {res && res.engine === "offline-template" && res.passages.length > 0 && <div className="small muted mt">Found by matching words, because AI is not in use for this case. Check each one carefully.</div>}
    </div>
  );
}
