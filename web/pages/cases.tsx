import { areaTile } from "../areas";
import { useConfirm, SearchInput, Switch, DateInput, DataTable, Modal, Button, Field, Input, Textarea, Select, Avatar, useToast, SkeletonLines } from "../ui";
import { api, money, fmtDate, fmtDateTime, LIBS } from "../api";
import React, { useContext, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useLoad, useCase, MeCtx, canWrite, PageHead, useTrash } from "../shared";
import { useAiOn, EventsAi } from "../assist";
import { AddDocuments } from "./library";
import { PrepareCase } from "../prepare";
import { TodoList } from "../todo";
import { Tour, tourSeen } from "../tour";
import { Plus, Pencil, Check, Upload, Sparkle, X } from "../icons";

export const ACTION: Record<string, string> = {
  "case.create": "created the case", "case.update": "edited case details", "member.set": "changed case access", "document.import": "imported a document", "document.unpack": "unpacked a zip attachment", "document.ocr": "read the scanned pages of a PDF (OCR)", "document.ocr_again": "read the scanned pages or tables of a PDF again", "document.ocr_broken_layer": "found PDF pages with unreadable text and queued them for OCR", "document.forward_original": "took the sender and date of a forwarded email from the original email", "document.forward_parties": "removed people who only forwarded an email from its parties",
  "document.update": "updated a document", "document.read_text": "read the text of an Office file", "evidence.create": "extracted evidence", "evidence.update": "edited evidence", "evidence.link": "linked evidence to a claim", "evidence.link_update": "changed an evidence link", "evidence.unlink": "removed an evidence link", "claim.confirm": "confirmed the inputs of a claim", "ai.switch_on": "switched AI on for this case", "ai.switch_off": "switched AI off for this case", "highlight.create": "marked a passage as important", "highlight.delete": "removed an important passage", "report.run": "ran a financial scenario", "ai.summarise": "summarised a claim", "ai.find_passages": "searched a document for evidence", "ai.suggest_claims": "asked the AI to suggest claims", "ai.document_details": "asked the AI for document details", "ai.suggest_notes": "asked the AI for strategy ideas", "ai.suggest_categories": "asked the AI to sort ledger rows", "transactions.categorise": "changed ledger row types", "ai.suggest_events": "asked the AI for chronology events", "event.create": "added chronology events", "event.delete": "moved a chronology event to the Trash", "event.restore": "restored a chronology event", "note.restore": "restored a strategy note", "ai.pack_check": "asked the AI to check the pack", "ai.ask": "asked the AI a question", "ai.suggest_arguments": "asked the AI for arguments", "ai.exec_summary": "asked the AI for an executive summary",
  "ai.draft": "drafted a claim", "claim.approve": "approved a claim", "pack.issue": "issued a dispute pack", "note.create": "added a strategy note", "note.delete": "moved a strategy note to the Trash",
  "scenario.create": "created a financial scenario", "claim.create": "created a claim", "claim.update": "edited a claim", "note.update": "edited a strategy note", "scenario.update": "edited a financial scenario",
};
// The same action repeated, said once with its count ("extracted 7 evidence items").
const MANY: Record<string, (n: number) => string> = {
  "evidence.create": (n) => `extracted ${n} evidence items`, "highlight.create": (n) => `marked ${n} passages as important`, "document.import": (n) => `imported ${n} documents`, "document.unpack": (n) => `unpacked ${n} zip attachments`, "document.ocr": (n) => `read the scanned pages of ${n} PDFs (OCR)`, "document.ocr_again": (n) => `read ${n} PDFs again`, "document.ocr_broken_layer": (n) => `found unreadable text in ${n} PDFs and queued it for OCR`, "document.forward_original": (n) => `took the sender and date of ${n} forwarded emails from the original emails`, "document.forward_parties": (n) => `removed forwarders from the parties of ${n} emails`,
  "document.update": (n) => `made ${n} document updates`, "claim.update": (n) => `made ${n} edits to claims`,
  "note.create": (n) => `added ${n} strategy notes`, "claim.create": (n) => `created ${n} claims`, "report.run": (n) => `ran ${n} financial scenarios`,
};
export const when = (s: string | null) => (s ? new Date(s.replace(" ", "T") + "Z").toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const ROLE_HINT: Record<string, string> = {
  editor: "Can import, review, extract evidence and draft claims.", viewer: "Can read everything but change nothing.", owner: "Full access, including managing who is on the case.",
};
type Party = { name: string; role: string };
const blankCase = { title: "", reference: "", parties: [{ name: "", role: "Claimant" }, { name: "", role: "Respondent" }] as Party[], description: "", outcome_sought: "" };

/** Title, reference, parties, description and outcome: used for both new and edited cases. */
function CaseFields({ f, set }: { f: typeof blankCase; set: (f: typeof blankCase) => void }) {
  const on = (k: Exclude<keyof typeof blankCase, "parties">) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set({ ...f, [k]: e.target.value });
  const party = (i: number, patch: Partial<Party>) => set({ ...f, parties: f.parties.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  return (
    <>
      <Field label="Case title" required><Input required value={f.title} onChange={on("title")} placeholder="e.g. Totara Civil Ltd v Rimu Bay Developments Ltd" /></Field>
      <div className="grid2">
        {f.parties.slice(0, 2).map((p, i) => <Field key={i} label={p.role} optional><Input value={p.name} onChange={(e) => party(i, { name: e.target.value })} /></Field>)}
      </div>
      {f.parties.slice(2).map((p, j) => { const i = j + 2; return (
        <div key={i} className="partyrow">
          <Field label="Other party"><Input value={p.name} onChange={(e) => party(i, { name: e.target.value })} /></Field>
          <Field label="Role in the dispute"><Input value={p.role} placeholder="e.g. Second respondent, Insurer" onChange={(e) => party(i, { role: e.target.value })} /></Field>
          <button type="button" className="iconbtn" aria-label={`Remove ${p.name || "this party"}`} onClick={() => set({ ...f, parties: f.parties.filter((_, x) => x !== i) })}><X size={15} /></button>
        </div>); })}
      <button type="button" className="link small addbtn" onClick={() => set({ ...f, parties: [...f.parties, { name: "", role: "" }] })}><Plus size={13} />Add another party</button>
      <Field label="Reference" optional hint="Your file number or the tribunal's reference."><Input value={f.reference} onChange={on("reference")} /></Field>
      <Field label="What the dispute is about" optional><Textarea rows={2} value={f.description} onChange={on("description")} /></Field>
      <Field label="Outcome sought" optional><Textarea rows={2} value={f.outcome_sought} onChange={on("outcome_sought")} /></Field>
    </>
  );
}
const toBody = (f: typeof blankCase) => ({
  title: f.title, reference: f.reference || null, description: f.description || null, outcome_sought: f.outcome_sought || null,
  parties: f.parties.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim(), role: p.role.trim() || "Other party" })),
});

export function CaseList() {
  const [cases, reloadCases, loadErr] = useLoad<any[]>(() => api("/cases"), []);
  const [deleted, reloadDeleted] = useLoad<any[]>(() => api("/trash/cases"), []);
  const toast = useToast();
  const confirmDel = useConfirm();
  const purgeCase = async (t: any) => {
    if (!(await confirmDel({ title: `Delete “${t.label}” forever?`, body: "All its stored files and document text are removed for good, and the case can no longer be restored. This cannot be undone.", confirmLabel: "Delete forever", tone: "danger" }))) return;
    try { await api(`/trash/${t.id}`, { method: "DELETE" }); toast(<>“{t.label}” deleted forever.</>); reloadDeleted(); }
    catch (e: any) { toast(e.message, "bad"); }
  };
  const restoreCase = async (t: any) => {
    try { await api(`/trash/${t.id}/restore`, { method: "POST" }); toast(<>“{t.label}” restored.</>); reloadDeleted(); reloadCases(); }
    catch (e: any) { toast(e.message, "bad"); }
  };
  const [params, setParams] = useSearchParams();
  const [creating, setCreatingRaw] = useState(params.get("new") === "1");
  const setCreating = (v: boolean) => { setCreatingRaw(v); if (!v && params.get("new")) setParams({}, { replace: true }); };
  useEffect(() => { if (params.get("new") === "1") setCreatingRaw(true); }, [params]);
  const [f, setF] = useState(blankCase);
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const shown = cases?.filter((c) => !q || `${c.title} ${c.reference} ${c.parties.map((p: any) => p.name).join(" ")}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="pad">
      <div className="pagetitle">
        <div><h1>All cases</h1><p className="muted">Each dispute has its own libraries, evidence, claims and access list. You see the cases you are a member of.</p></div>
        {!creating && <button onClick={() => setCreating(true)}><Plus size={15} />New case</button>}
      </div>
      {creating && (
        <Modal title="New case" description="You become the owner and can add your team afterwards." busy={busy}
          onClose={() => { setCreating(false); setF(blankCase); setErr(""); }}
          onSubmit={async () => {
            setBusy(true); setErr("");
            try { const r = await api("/cases", { body: toBody(f) }); nav(`/cases/${r.id}`); } catch (x: any) { setErr(x.message); setBusy(false); }
          }}
          footer={<><Button type="button" variant="secondary" disabled={busy} onClick={() => { setCreating(false); setF(blankCase); }}>Cancel</Button><Button loading={busy}>{busy ? "Creating…" : "Create case"}</Button></>}>
          {err && <div className="error" role="alert">{err}</div>}
          <CaseFields f={f} set={setF} />
        </Modal>
      )}
      {loadErr && <div className="error">{loadErr}</div>}
      {!cases && !loadErr && <SkeletonLines lines={5} label="Loading cases" />}
      {cases && cases.length > 0 && (
        <>
          <div className="toolbar"><SearchInput placeholder="Search by title, reference or party" value={q} onChange={setQ} label="Search cases" /></div>
          <DataTable rows={shown} rowKey={(c: any) => c.id} onRowClick={(c: any) => nav(`/cases/${c.id}`)} caption="Cases"
            defaultSort={{ key: "activity", dir: "desc" }} empty={<>No case matches "{q}".</>}
            columns={[
              { key: "title", header: "Case", sort: (c: any) => c.title, render: (c: any) => <><Link to={`/cases/${c.id}`} className="strong">{c.title}</Link><div className="muted small">{c.reference || "No reference"}</div></> },
              { key: "parties", header: "Parties", className: "small", render: (c: any) => c.parties.map((p: any) => p.name).join(" v ") || <span className="muted">Not set</span> },
              { key: "docs", header: "Documents", align: "right", sort: (c: any) => c.documents, render: (c: any) => c.documents },
              { key: "claims", header: "Claims", align: "right", sort: (c: any) => c.claims, render: (c: any) => c.claims },
              { key: "role", header: "Your role", sort: (c: any) => c.role, render: (c: any) => <span className="badge nodot">{c.role[0].toUpperCase() + c.role.slice(1)}</span> },
              { key: "activity", header: "Last activity", className: "muted small nowrap", sort: (c: any) => c.last_activity || c.created_at, render: (c: any) => when(c.last_activity || c.created_at) },
            ]} />
        </>
      )}
      {cases && !cases.length && !creating && (
        <div className="empty">You are not a member of any case yet. Create one with <b>New case</b>, or ask a case owner to add you.</div>
      )}
      {deleted && deleted.length > 0 && <section className="card deleted-cases" aria-label="Deleted cases">
        <div className="h3">Deleted cases</div>
        <p className="small muted">Only their owners see these. Nobody can open a deleted case until it is restored.</p>
        <ul className="plainlist">{deleted.map((t) => <li key={t.id} className="row between gap">
          <span><b>{t.label}</b> <span className="small muted">deleted by {t.deleted_by ?? "someone"}, {fmtDateTime(t.deleted_at)}</span></span>
          <span className="row gap nowrap"><button className="link small danger" onClick={() => purgeCase(t)}>Delete forever</button><button className="secondary sm" onClick={() => restoreCase(t)}>Restore</button></span></li>)}</ul>
      </section>}
    </div>
  );
}

/** The workflow as a checklist that ticks itself from the case data, with one "next step" button. */
function CaseSteps({ kase }: { kase: any }) {
  const st = kase.stats, cid = kase.id;
  const docs = Object.entries(kase.counts).filter(([k]) => k !== "strategy").reduce((n, [, v]) => n + Number(v), 0);
  const firstLib = (["correspondence", "contracts", "legal", "reports", "financial"].find((l) => kase.counts[l])) || "correspondence";
  const steps: { done: boolean; optional?: boolean; title: string; body: string; to: string; cta: string; sub?: string }[] = [
    { done: docs > 0, title: "Add documents", body: "Add emails, contracts, legal material, reports and the financial ledger to the libraries.", to: docs > 0 ? `library/${firstLib}` : "?add=1", cta: "Add documents" },
    { done: st.claims > 0, title: "List the claims", body: "Create one claim for each thing you are asking for, e.g. unpaid amounts or an extension of time.", to: "claims", cta: "Create a claim" },
    { done: st.evidence > 0, title: "Mark the evidence", body: "Open a document and select the passage that proves a point, then link it to a claim.", to: `library/${firstLib}`, cta: "Open the documents" },
    (() => {
      // A money claim with no amount yet: calculate it in place on that claim; otherwise import the ledger first.
      const fc = kase.claims.find((c: any) => c.remedy_type !== "non_financial" && c.amount == null);
      const done = (st.claims > 0 && st.fin_claims === 0) || st.reports > 0 || (st.fin_claims > 0 && !fc);
      return { done, optional: st.claims > 0 && st.fin_claims === 0, title: "Calculate the amounts",
        body: !st.transactions ? "Import the ledger (CSV) into the Financial library first: the amounts are worked out from it." : fc ? `Pick what was charged and what was paid; the app works out the amount for ${fc.ref} and puts it on the claim.` : "Set up a calculation on the ledger and run it to get a citable figure.",
        to: !st.transactions ? "library/financial" : fc ? `claims/${fc.id}?tab=ai&calc=1` : "scenarios",
        cta: !st.transactions ? "Import the ledger" : fc ? `Calculate the amount for ${fc.ref}` : "Set up a scenario" };
    })(),
    { done: st.claims > 0 && st.approved === st.claims && !st.stale, title: st.stale ? "Recheck approved claims" : "Draft and approve each claim",
      body: st.stale ? `${st.stale} approved ${st.stale === 1 ? "claim relies" : "claims rely"} on evidence, notes or reports that changed since approval. Review and approve again.` : "Write each claim yourself or with AI, check it, then approve it.",
      to: "claims", cta: "Go to claims", sub: st.stale ? "" : st.claims ? `${st.approved} of ${st.claims} approved` : "" },
    { done: st.packs > 0 && !st.pack_outdated, title: "Issue the dispute pack", body: st.packs ? "Claims changed since the last pack. Issue a new version." : "Generate the Word and PDF pack from the approved claims.", to: "packs", cta: "Issue the pack" },
  ];
  const next = steps.findIndex((s) => !s.done);
  const doneN = steps.filter((s) => s.done).length;
  const cur = next === -1 ? null : steps[next];
  return (
    <section className="card stepper-card" aria-label="Case progress">
      <div className="stepper-head">
        <div className="h3 nomb">Progress</div>
        <span className="muted small">{doneN} of {steps.length} steps done</span>
      </div>
      <ol className="hstepper">
        {steps.map((s, i) => (
          <li key={i} className={s.done ? "done" : i === next ? "current" : ""} aria-current={i === next ? "step" : undefined}>
            <Link to={`/cases/${cid}/${s.to}`} className="stepper-link" title={s.body}>
              <span className="stepper-dot">{s.done ? <Check size={14} /> : i + 1}</span>
              <span className="stepper-title">{s.title}</span>
              {s.optional && <span className="stepper-opt">Not needed</span>}
            </Link>
          </li>
        ))}
      </ol>
      {!cur && (
        <div className="stepper-now done"><Check size={16} /><span>All steps complete. The latest dispute pack includes every approved claim.</span></div>
      )}
    </section>
  );
}

export function CaseHome() {
  const { kase, reload, version } = useCase();
  const ai = useAiOn();
  const write = canWrite(kase.role);
  const [url, setUrl] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [touring, setTouring] = useState(() => !tourSeen());
  const [todo, reloadTodo] = useLoad<any[]>(() => api(`/cases/${kase.id}/todo`), [kase.id, version]);
  // ?add=1 (from a "next step" or Home) opens Add documents straight away.
  useEffect(() => { if (url.get("add") === "1") { if (write) setAdding(true); setUrl({}, { replace: true }); } }, [url]);
  const changed = () => { reload(); reloadTodo(); };
  const trash = useTrash();
  const navTo = useNavigate();
  const delCase = async () => { if (await trash(`/cases/${kase.id}`, "this case", "Nobody can open it until you restore it from Deleted cases on the Cases page. A case with approved claims or an issued dispute pack cannot be deleted.")) navTo("/cases"); };
  const [allActivity, setAllActivity] = useState(false);
  const [activity] = useLoad<any[]>(() => api(`/cases/${kase.id}/audit`), [kase.id, version]);
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState(blankCase);
  const [err, setErr] = useState("");
  const docs = Object.entries(kase.counts).filter(([k]) => k !== "strategy").reduce((n, [, v]) => n + Number(v), 0);
  const st = kase.stats;
  // Name the claim an activity concerns, when the audit detail records one.
  const subject = (a: any) => {
    let d: any = null; try { d = JSON.parse(a.detail || "null"); } catch { /* plain text */ }
    const ref = d?.claim && kase.claims.find((c: any) => c.id === Number(d.claim))?.ref;
    const r = ref || d?.ref;
    return r ? <> <span className="nowrap">{r}</span></> : null;
  };
  // The same person doing the same thing in a row (e.g. saving 7 evidence items) reads as one line.
  const grouped = (activity || []).reduce((out: any[], a) => {
    const last = out[out.length - 1];
    if (last && last.name === a.name && last.action === a.action && Math.abs(Date.parse(last.at.replace(" ", "T")) - Date.parse(a.at.replace(" ", "T"))) < 15 * 60_000) last.n++;
    else out.push({ ...a, n: 1 });
    return out;
  }, []);
  const empty = docs === 0 && st.claims === 0;
  const startEdit = () => {
    // Claimant and respondent first; every other party is kept as it is.
    const side = (role: string) => kase.parties.find((p: Party) => p.role.toLowerCase().startsWith(role.toLowerCase())) ?? { name: "", role };
    const main: Party[] = [side("Claimant"), side("Respondent")];
    setF({ title: kase.title, reference: kase.reference || "", parties: [...main, ...kase.parties.filter((p: Party) => !main.includes(p))], description: kase.description || "", outcome_sought: kase.outcome_sought || "" });
    setErr(""); setEditing(true);
  };
  return (
    <div className="pad">
      <CaseHero kase={kase} onEdit={write ? startEdit : undefined} />
      {write && <div className="casebar">
        <button className={empty ? "" : "secondary"} onClick={() => setAdding(true)}><Upload size={15} />Add documents</button>
        {ai && !empty && <button className="secondary" onClick={() => setPreparing(true)}><Sparkle size={15} />Prepare the case with AI</button>}
        <button className="link small" onClick={() => setTouring(true)}>How it works</button>
      </div>}
      {adding && <AddDocuments onClose={() => setAdding(false)} onDone={changed} />}
      {preparing && <PrepareCase caseId={kase.id} onClose={() => setPreparing(false)} onDone={changed} />}
      {touring && <Tour onClose={() => setTouring(false)} />}
      {editing && (
        <Modal title="Edit case details" onClose={() => setEditing(false)}
          onSubmit={async () => {
            try { await api(`/cases/${kase.id}`, { method: "PATCH", body: toBody(f) }); setEditing(false); reload(); } catch (x: any) { setErr(x.message); }
          }}
          footer={<>{kase.role === "owner" && <button type="button" className="secondary del push-left" onClick={delCase}>Delete case</button>}<Button type="button" variant="secondary" onClick={() => setEditing(false)}>Cancel</Button><Button>Save details</Button></>}>
          {err && <div className="error" role="alert">{err}</div>}
          <CaseFields f={f} set={setF} />
        </Modal>
      )}
      <div className="overview">
        <div className="overview-main">
          <CaseSteps kase={kase} />
          {!empty && todo && todo.length > 0 && <section className="card todo tocheck" aria-label="To check">
            <div className="sectionhead"><div className="h3 nomb">To check</div><span className="muted small">{todo.length} {todo.length === 1 ? "thing needs" : "things need"} you</span></div>
            <TodoList items={todo} limit={6} firstPrimary />
          </section>}
          {empty ? <QuickStart kase={kase} /> : (
            <>
              {kase.claims.some((c: any) => Number(c.amount) > 0) ? <div className="grid2 top">
                <ClaimValues kase={kase} />
                <Timeline kase={kase} />
              </div> : <Timeline kase={kase} />}
            </>
          )}
        </div>
        <aside className="overview-side">
          <div className="card">
            <div className="h3">Case details</div>
            <dl className="dl stack">
              {kase.parties.map((p: any) => <React.Fragment key={p.name + p.role}><dt>{p.role}</dt><dd>{p.name}</dd></React.Fragment>)}
              <dt>Outcome sought</dt><dd className="prewrap">{kase.outcome_sought || <span className="muted">Not set</span>}</dd>
              <dt>Team</dt>
              <dd className="team-list">
                {kase.members.map((m: any) => <span key={m.id} className="teammate"><Avatar name={m.name} size={24} /><span>{m.name}<span className="muted small"> · {m.role}</span></span></span>)}
              </dd>
            </dl>
            <Link className="small" to={`/cases/${kase.id}/members`}>Manage who has access</Link>
          </div>
          {!empty && (
            <div className="card">
              <div className="h3">Recent activity</div>
              {!activity ? <SkeletonLines lines={4} /> : (
                <ul className="activity">
                  {grouped.slice(0, allActivity ? 30 : 5).map((a) => (
                    <li key={a.id} className="act2"><span><b>{a.name || "Someone"}</b> {a.n > 1 ? (MANY[a.action]?.(a.n) ?? `${ACTION[a.action] || a.action.replace(".", " ")} ${a.n} times`) : <>{ACTION[a.action] || a.action.replace(".", " ")}{subject(a)}</>}</span><span className="muted small">{when(a.at)}</span></li>
                  ))}
                </ul>
              )}
              {activity && grouped.length > 5 && <button className="link small mt" onClick={() => setAllActivity(!allActivity)}>{allActivity ? "Show less" : "See all activity"}</button>}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

export function Members() {
  const confirm = useConfirm();
  const { kase, reload } = useCase();
  const me = useContext(MeCtx)!;
  const [err, setErr] = useState("");
  const set = async (user_id: number, role: string | null) => {
    try { await api(`/cases/${kase.id}/members`, { method: "PUT", body: { user_id, role } }); setErr(""); reload(); } catch (e: any) { setErr(e.message); }
  };
  const setAi = async (on: boolean) => { try { await api(`/cases/${kase.id}/ai`, { method: "PUT", body: { on } }); setErr(""); reload(); } catch (e: any) { setErr(e.message); } };
  const [users] = useLoad<any[]>(() => api("/users"), []);
  const [pick, setPick] = useState({ user_id: "", role: "editor" });
  const [adding, setAdding] = useState(false);
  const others = (users || []).filter((u) => !u.disabled && !kase.members.some((m: any) => m.id === u.id));
  return (
    <div className="pad">
      <PageHead icon={areaTile("members")} title="Access & permissions" lead="Owners manage who can see this case. Editors can import, review, extract evidence and draft claims. Viewers can read everything but change nothing.">
        {kase.role === "owner" && <Button icon={<Plus size={15} />} onClick={() => setAdding(true)}>Add person</Button>}
      </PageHead>
      {err && <div className="error">{err}</div>}
      {me.ai.enabled && <section className="card aiswitch" aria-label="AI for this case">
        <Switch checked={!kase.ai_off} disabled={kase.role !== "owner"} onChange={setAi} label={<b>Use AI for this case</b>} />
        <p className="small muted nomt nomb">{kase.ai_off
          ? "Off: no text from this case is sent to the AI. Its buttons are hidden, or match words and fill in a template on this system instead."
          : "On: when someone uses an AI button, the documents and notes it needs are sent to Claude, the AI service by Anthropic. Switch it off if the documents of this case must not leave this system."}{kase.role !== "owner" && " Only a case owner can change this."}</p>
      </section>}
      <table className="tbl">
        <thead><tr><th>Member</th><th>Role</th><th /></tr></thead>
        <tbody>
          {kase.members.map((m: any) => (
            <tr key={m.id}>
              <td><span className="strong">{m.name}</span>{m.id === me.user.id && <span className="muted small"> (you)</span>}<div className="muted small">{m.email}</div></td>
              <td>
                <select aria-label={`Role for ${m.name}`} disabled={kase.role !== "owner"} value={m.role} onChange={(e) => set(m.id, e.target.value)}>
                  <option value="owner">Owner</option><option value="editor">Editor</option><option value="viewer">Viewer</option>
                </select>
              </td>
              <td className="rowactions">{kase.role === "owner" && m.id !== me.user.id && <button className="link danger" onClick={async () => { if (await confirm({ title: `Remove ${m.name} from this case?`, body: "They lose access to this case immediately. You can add them again later.", confirmLabel: "Remove", tone: "danger" })) set(m.id, null); }}>Remove</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {adding && (
        <Modal size="sm" title="Add someone to this case" onClose={() => setAdding(false)}
          onSubmit={async () => { if (pick.user_id) { await set(Number(pick.user_id), pick.role); setPick({ ...pick, user_id: "" }); setAdding(false); } }}
          footer={others.length ? <><Button type="button" variant="secondary" onClick={() => setAdding(false)}>Cancel</Button><Button>Add to case</Button></> : <Button type="button" variant="secondary" onClick={() => setAdding(false)}>Close</Button>}>
          {others.length === 0 ? <p className="muted small">Everyone in the workspace is already on this case.{me.user.is_admin ? <> Add new people under <Link to="/admin/users">Users</Link>.</> : " Ask an administrator to add new people."}</p> : <>
            <Field label="Person" required>
              <Select required placeholder="Choose a person…" value={pick.user_id} onChange={(e) => setPick({ ...pick, user_id: e.target.value })}
                options={others.map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))} />
            </Field>
            <Field label="Role" hint={ROLE_HINT[pick.role]}>
              <Select value={pick.role} onChange={(e) => setPick({ ...pick, role: e.target.value })}
                options={[{ value: "editor", label: "Editor" }, { value: "viewer", label: "Viewer" }, { value: "owner", label: "Owner" }]} />
            </Field>
          </>}
        </Modal>
      )}
    </div>
  );
}

const cur = (n: number) => { const m = money(n); return <span className="amt"><span className="cur">NZ$</span>{m.replace("$", "")}</span>; };

/** Case header: reference, parties, team, the total claimed. */
function CaseHero({ kase, onEdit }: { kase: any; onEdit?: () => void }) {
  const claimant = kase.parties.find((p: any) => /claimant|contractor/i.test(p.role));
  const others = kase.parties.filter((p: any) => p !== claimant);
  const total = kase.claims.filter((c: any) => c.relation_type === "independent").reduce((n: number, c: any) => n + (Number(c.amount) || 0), 0);
  return (
    <section className="hero">
      <div className="hero-main">
        <span className="monogram" aria-hidden="true">{monogram(kase.title)}</span>
        <div style={{ minWidth: 0 }}>
          <h1>{kase.title}</h1>
          {claimant && others.length > 0 && !kase.title.includes(claimant.name) ? (
            <div className="hero-parties">
              <span className="party">{claimant.name}<span className="prole">{claimant.role}</span></span><span className="vs">v</span>
              {others.map((p: any) => <span key={p.name} className="party">{p.name}<span className="prole">{p.role}</span></span>)}
            </div>
          ) : kase.description ? <p className="muted hero-desc">{kase.description}</p> : null}
          <div className="hero-meta">
            <span className="chip ref">{kase.reference || "No reference"}</span>
            <span className="chip">You are {kase.role === "owner" ? "an owner" : `an ${kase.role}`}</span>
          </div>
        </div>
      </div>
      <div className="hero-side">
        {onEdit && <button className="secondary sm" onClick={onEdit}><Pencil size={14} />Edit details</button>}
        {total > 0 && <div className="hero-total"><div className="lbl">Total claimed</div>{cur(total)}</div>}
      </div>
    </section>
  );
}

/** One bar per claim, scaled to the largest; overlapping/alternative claims are hatched as they do not add to the total. */
function ClaimValues({ kase }: { kase: any }) {
  const rows = kase.claims.filter((c: any) => Number(c.amount) > 0);
  const max = Math.max(1, ...rows.map((c: any) => Number(c.amount)));
  return (
    <div className="card">
      <div className="h3">Claim values</div>
      {!rows.length ? <div className="muted small">No amounts yet. Set an amount on a claim, or calculate one in Financial scenarios.</div> : (
        <>
          <div className="bars">
            {rows.map((c: any) => (
              <Link key={c.id} to={`/cases/${kase.id}/claims/${c.id}`} className="bar-row">
                <span className="bar-title"><b>{c.ref}</b>{c.title}</span><span className="bar-amt">{money(c.amount)}</span>
                <span className="bar-track"><span className={`bar-fill ${c.relation_type !== "independent" ? "overlap" : c.status === "approved" ? "approved" : ""}`} style={{ width: `${(Number(c.amount) / max) * 100}%`, display: "block" }} /></span>
              </Link>
            ))}
          </div>
          <div className="bar-legend"><span><i style={{ background: "#22a06b" }} />Approved</span><span><i style={{ background: "#3b5bdb" }} />Not approved yet</span><span><i style={{ background: "#c7cedb" }} />Overlap or fallback (not counted twice)</span></div>
        </>
      )}
    </div>
  );
}

const TL: Record<string, { tone: string; text: (e: any) => React.ReactNode; to?: (e: any, cid: number) => string; sub: (e: any) => string }> = {
  document: { tone: "", text: (e) => e.title, to: (e, cid) => `/cases/${cid}/documents/${e.id}`, sub: (e) => LIBS[e.library] || e.library },
  report: { tone: "scenarios", text: (e) => <>Financial report {e.ref}</>, sub: (e) => (e.result != null ? `Result ${money(e.result)}` : "Scenario run") },
  approval: { tone: "claims", text: (e) => <>{e.ref} approved (version {e.version_no})</>, to: (e, cid) => `/cases/${cid}/claims/${e.claim_id}`, sub: () => "Claim" },
  pack: { tone: "packs", text: (e) => <>Dispute pack v{e.version_no} issued</>, to: (_e, cid) => `/cases/${cid}/packs`, sub: () => "Pack" },
  event: { tone: "evidence", text: (e) => e.title, to: (e, cid) => (e.document_id ? `/cases/${cid}/documents/${e.document_id}${e.page ? `?page=${e.page}` : ""}` : ""), sub: () => "Event" },
};

/** An event a person adds by hand, such as a meeting or phone call that no document records. */
function AddEvent({ caseId, onClose, onDone }: { caseId: number; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState("");
  const [title, setTitle] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!date) { setErr("Choose the date it happened."); return; }
    setBusy(true); setErr("");
    try { await api(`/cases/${caseId}/events`, { body: { events: [{ date, title }] } }); onDone(); } catch (x: any) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal size="sm" title="Add an event" description="For something no document shows, such as a phone call or a site meeting." busy={busy} onClose={onClose} onSubmit={save}
      footer={<><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy}>Add event</Button></>}>
      {err && <div className="error" role="alert">{err}</div>}
      <Field label="Date" required><DateInput value={date} onChange={setDate} /></Field>
      <Field label="What happened" required><Input required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Site meeting: the engineer agreed to the extra work" /></Field>
    </Modal>
  );
}

/** Chronology: dated documents, then the team's milestones. */
function Timeline({ kase }: { kase: any }) {
  const { version } = useCase();
  const [items, reload] = useLoad<any[]>(() => api(`/cases/${kase.id}/timeline`), [kase.id, version]);
  const [all, setAll] = useState(false);
  const [finding, setFinding] = useState(false);
  const [adding, setAdding] = useState(false);
  const trash = useTrash();
  const ai = useAiOn() && canWrite(kase.role) && ["contracts", "correspondence", "reports", "legal"].some((l) => kase.counts[l]);
  const list = items || [];
  const shown = all ? list : list.slice(-8);
  let year = "";
  return (
    <div className="card">
      <div className="sectionhead"><div className="h3 nomb">Chronology</div><span className="row gap wrap">{canWrite(kase.role) && <button className="secondary sm" onClick={() => setAdding(true)}>Add event</button>}{ai && <button className="secondary sm" onClick={() => setFinding(true)}>Find events with AI</button>}{list.length > 8 && <button className="link" onClick={() => setAll(!all)}>{all ? "Show recent" : `Show all ${list.length}`}</button>}</span></div>
      {adding && <AddEvent caseId={kase.id} onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
      {finding && <EventsAi caseId={kase.id} onClose={() => setFinding(false)} onDone={() => { setFinding(false); reload(); }} />}
      {!items ? <SkeletonLines lines={4} /> : !list.length ? <div className="muted small">Dated documents and milestones appear here as you import and work on the case.</div> : (
        <ol className="timeline">
          {shown.flatMap((e, i) => {
            const t = TL[e.type]; const y = String(e.date || "").slice(0, 4); const out: React.ReactNode[] = [];
            if (y && y !== year) { year = y; out.push(<li key={`y${y}${i}`} className="tl-year"><span /><span>{y}</span></li>); }
            const to = t.to?.(e, kase.id);
            out.push(
              <li key={`${e.type}${e.id ?? e.claim_id}-${e.version_no ?? ""}-${i}`}>
                {areaTile(e.type === "document" ? e.library : t.tone, "sm")}
                <span style={{ minWidth: 0 }}>{to ? <Link className="tl-title" to={to}>{t.text(e)}</Link> : <span className="tl-title">{t.text(e)}</span>}<div className="tl-sub">{t.sub(e)}</div></span>
                <span className="tl-date">{fmtDate(e.date)}{e.type === "event" && canWrite(kase.role) && <button className="link small" aria-label={`Remove “${e.title}” from the chronology`} onClick={async () => { if (await trash(`/events/${e.id}`, "this event", `“${e.title}” leaves the chronology. You can restore it from the Trash of this case.`)) reload(); }}>Remove</button>}</span>
              </li>,
            );
            return out;
          })}
        </ol>
      )}
    </div>
  );
}

/** "Totara Civil Ltd v Rimu Bay" -> "TR": the first letter of each side, or of the first two words. */
const monogram = (t: string) => {
  const sides = t.split(/\s+v\.?\s+/i);
  const pick = sides.length > 1 ? sides.map((x) => x.trim()[0]) : t.split(/\s+/).map((w) => w[0]);
  return pick.filter(Boolean).slice(0, 2).join("").toUpperCase();
};

/** Empty case: three obvious ways to start. */
function QuickStart({ kase }: { kase: any }) {
  const write = canWrite(kase.role);
  const items = [
    { area: "correspondence", title: "Add documents", body: "Drop every file at once: emails, the contract, reports and the ledger. The app sorts them for you.", to: "?add=1" },
    { area: "claims", title: "Add a claim", body: "One claim for each thing you are asking for. You can add evidence later.", to: "claims?new=1" },
  ];
  return (
    <section className="quickstart" aria-label="Get started">
      {items.map((q) => (
        <Link key={q.title} to={write ? `/cases/${kase.id}/${q.to}` : `/cases/${kase.id}/${q.to.split("?")[0]}`} className="qs-card">
          {areaTile(q.area)}
          <span className="qs-title">{q.title}</span>
          <span className="muted small">{q.body}</span>
        </Link>
      ))}
    </section>
  );
}
