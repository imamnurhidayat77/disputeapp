import { areaTile } from "../areas";
import { Help, PageSkeleton, SkeletonLines, SkeletonRows } from "../ui";
import { useConfirm, Modal, Button, Field, Input, Select, Textarea, useToast, DateInput } from "../ui";
import React, { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, money, label, fmtDate, fmtDateTime } from "../api";
import { useLoad, useCase, canWrite, PageHead, useAction, ErrorBox, startClaimTask, useTrash, useUnsaved } from "../shared";
import { EvidenceCard, Citation } from "./library";
import { guess, cat } from "./financial";
import { useAiOn } from "../assist";
import { Alert, Plus, ArrowLeft, Check, ChevronRight } from "../icons";

export function Claims() {
  const { kase, reload: reloadCase } = useCase();
  const [claims, reloadClaims, loadErr] = useLoad<any[]>(() => api(`/cases/${kase.id}/claims`), [kase.id]);
  const [suggesting, setSuggesting] = useState(false);
  const hasDocs = ["contracts", "correspondence", "reports", "legal"].some((l) => kase.counts[l]);
  const [qs, setQs] = useSearchParams();
  const [creating, setCreating] = useState(qs.get("new") === "1");
  useEffect(() => { if (qs.get("new") === "1") { setCreating(true); setQs({}, { replace: true }); } }, [qs]);
  const [f, setF] = useState({ title: "", remedy_type: "financial" });
  const { busy, err, run } = useAction();
  const nav = useNavigate();
  const write = canWrite(kase.role);
  const total = (claims || []).filter((c) => c.relation_type === "independent").reduce((n, c) => n + (c.amount || 0), 0);
  return (
    <div className="pad">
      <PageHead icon={areaTile("claims")} title="Claims" lead="A claim is one thing you ask for, such as unpaid invoices or more time. Fill in its four parts yourself or let AI draft them from your evidence, then approve it. Only approved claims go into the dispute pack.">
        {write && <span className="row gap">{hasDocs && <button className="secondary" onClick={() => setSuggesting(true)}>Suggest claims with AI</button>}<button onClick={() => setCreating(true)}><Plus size={15} />New claim</button></span>}
      </PageHead>
      {suggesting && <SuggestClaimsModal caseId={kase.id} onClose={() => setSuggesting(false)} onDone={() => { setSuggesting(false); reloadClaims(); reloadCase(); }} />}
      {creating && (
        <Modal title="New claim" description="Start with a title. You add the amount, summary, detail and evidence on the claim page." busy={!!busy} onClose={() => setCreating(false)}
          onSubmit={async () => { let id = 0; if (await run(async () => { id = (await api(`/cases/${kase.id}/claims`, { body: f })).id; })) { reloadCase(); nav(`/cases/${kase.id}/claims/${id}`); } }}
          footer={<><Button type="button" variant="secondary" disabled={!!busy} onClick={() => setCreating(false)}>Cancel</Button><Button loading={!!busy}>{busy ? "Creating…" : "Create and open"}</Button></>}>
          <ErrorBox msg={err} />
          <Field label="Title" required><Input required placeholder="e.g. Unpaid payment claims 7 to 9" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="What are you asking for?" hint="You can change it later.">
            <Select value={f.remedy_type} onChange={(e) => setF({ ...f, remedy_type: e.target.value })}
              options={[{ value: "financial", label: "Money" }, { value: "non_financial", label: "Something other than money (e.g. more time)" }, { value: "both", label: "Money and something else" }]} />
          </Field>
        </Modal>
      )}
      <ErrorBox msg={loadErr || ""} />
      {claims && claims.length === 0 && !creating ? (
        <div className="empty"><b>No claims yet.</b><div>{write && hasDocs ? <>Not sure what to claim? <button className="link" onClick={() => setSuggesting(true)}>Let the AI read your documents and suggest claims</button>, or create one yourself with New claim.</> : "Create the claims you expect to make. Evidence and strategy notes can then be linked to them."}</div></div>
      ) : (
        <table className="tbl">
          <thead><tr><th>Ref</th><th>Claim</th><th>Asking for</th><th className="num">Amount</th><th>Overlap</th><th className="num">Evidence</th><th>Status</th></tr></thead>
          <tbody>{claims?.map((c) => (
            <tr key={c.id} className="clickrow" onClick={(e) => { if (!(e.target as HTMLElement).closest("a")) nav(`/cases/${kase.id}/claims/${c.id}`); }}>
              <td className="nowrap"><Link to={`/cases/${kase.id}/claims/${c.id}`} className="strong">{c.ref}</Link></td>
              <td><Link to={`/cases/${kase.id}/claims/${c.id}`} className="strong">{c.title}</Link></td>
              <td className="small">{label(c.remedy_type)}</td>
              <td className="num">{c.amount != null ? <>{money(c.amount)}<div className="muted small">{label(c.amount_status)}</div></> : <span className="muted">—</span>}</td>
              <td className="small">{c.relation_type === "independent" ? "Stands alone" : `${c.relation_type === "overlaps" ? "Overlaps" : "Fallback for"} ${claims.find((x) => x.id === c.relation_claim_id)?.ref ?? "another claim"}`}</td>
              <td className="num">{c.links || <span className="muted">—</span>}</td>
              <td className="nowrap"><span className={`badge ${c.status}`}>{label(c.status)}</span>{c.approved_version ? <span className="small muted"> v{c.approved_version}</span> : ""}</td>
            </tr>
          ))}
          {claims && claims.length > 0 && <tr className="total"><td colSpan={3}>Total claimed</td><td className="num">{money(total)}</td><td colSpan={3} className="muted small">Claims that overlap or are a fallback are not counted twice.</td></tr>}
          {!claims && !loadErr && <SkeletonRows cols={7} />}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Text with [EV-001] / [FR-2 v1: line] citations rendered as links to the original location. */
export function CitedText({ text, evidence, reports }: { text: string; evidence: any[]; reports: any[] }) {
  const { kase } = useCase();
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of (text || "").matchAll(/\[([^\]]+)\]/g)) {
    parts.push(text.slice(last, m.index));
    if (/^GAP:/i.test(m[1])) parts.push(<mark key={m.index} className="gap">{m[0]}</mark>);
    else parts.push(<span key={m.index}>[{m[1].split(/([;,])/).map((p, i) => {
      const [ref, key] = p.trim().split(":").map((x) => x.trim());
      const ev = evidence.find((e) => e.ref === ref);
      const rep = reports.find((r) => r.ref === ref);
      if (ev) return <Link key={i} className="cite" title={ev.citation} to={ev.report_id ? `/cases/${kase.id}/reports/${ev.report_id}?key=${ev.location.key || ""}` : `/cases/${kase.id}/documents/${ev.document_id}?ev=${ev.id}`}>{p}</Link>;
      if (rep) return <Link key={i} className="cite" to={`/cases/${kase.id}/reports/${rep.id}?key=${key || ""}`}>{p}</Link>;
      return <span key={i}>{p}</span>;
    })}]</span>);
    last = m.index! + m[0].length;
  }
  parts.push(text.slice(last));
  return <div className="prewrap">{parts}</div>;
}

export function ClaimBuilder() {
  const toast = useToast();
  const nav = useNavigate();
  const { id } = useParams();
  const { kase, reload: reloadCase } = useCase();
  const [c, reload, loadErr] = useLoad<any>(() => api(`/claims/${id}`), [id]);
  const trash = useTrash();
  const del = async () => { if (await trash(`/claims/${c.id}`, `claim ${c.ref}`, `${c.ref} leaves the claims list, the To check list and the next dispute pack. Its evidence stays in the register. You can restore it from the Trash of this case.`)) { reloadCase(); nav(`/cases/${kase.id}/claims`); } };
  // ?tab=ai: coming back from gathering material lands on the AI drafting tab.
  const startTab = () => (new URLSearchParams(location.search).get("tab") === "ai" ? "ai" : "claim");
  const [tab, setTab] = useState(startTab);
  // ?calc=1 and ?find=1 (from the case overview) open "Calculate the amount" or "Find evidence" straight away.
  const wants = (k: string) => new URLSearchParams(location.search).get(k) === "1";
  const [finding, setFinding] = useState(() => wants("find"));
  // Bumped by the next-step button: AI drafting starts step 1 (Summarise) itself instead of only scrolling to it.
  const [kick, setKick] = useState<{ stage: "summarise" | "draft"; n: number } | null>(null);
  const start = (stage: "summarise" | "draft") => setKick((k) => ({ stage, n: (k?.n ?? 0) + 1 }));
  const [calcing, setCalcing] = useState(() => wants("calc"));
  useEffect(() => { setTab(startTab()); setCalcing(wants("calc")); setFinding(wants("find")); }, [id]);
  // Both forms stay mounted while another tab shows, so looking something up never loses what was typed.
  const [formDirty, setFormDirty] = useState(false);
  const [aiDirty, setAiDirty] = useState(false);
  useUnsaved(formDirty || aiDirty);
  if (loadErr) return <div className="pad"><ErrorBox msg={loadErr} /></div>;
  if (!c) return <PageSkeleton kind="detail" />;
  const refresh = () => { reload(); reloadCase(); };
  const write = canWrite(kase.role);
  const amountRep = c.reports.find((r: any) => r.id === c.amount_report_id);
  const staleRep = amountRep?.newer_version_available ? amountRep : null;
  const useLatest = async () => {
    try { const r = await api(`/claims/${c.id}/use-latest-report`, { method: "POST" }); toast(`Amount now cites ${r.ref}: ${money(r.amount)}.`); refresh(); }
    catch (x: any) { toast(x.message, "bad"); }
  };
  // Where to go next: switch to the right tab and bring the right section into view.
  const goTo = (t: string, heading?: string) => {
    setTab(t);
    if (heading) setTimeout(() => [...document.querySelectorAll<HTMLElement>(".h3")].find((h) => h.textContent?.startsWith(heading))?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  const stale = c.changes_since_approval.length > 0;
  // A summary made from no evidence says nothing useful: it does not count as a step done.
  const summarised = !!c.summary_run && (c.summary_run.inputs?.evidence?.length ?? 0) > 0;
  const caseEvidence = kase.stats.evidence as number;
  const hasDocs = ["contracts", "correspondence", "reports", "legal"].some((l) => kase.counts[l]);
  const firstLib = ["contracts", "correspondence", "reports", "legal", "financial"].find((l) => kase.counts[l]) || "contracts";
  const next = c.status === "approved" && !stale ? { text: `${c.ref} is approved. Issue the dispute pack to send it; corrections later make a new version.`, cta: "Go to the dispute pack", go: () => nav(`/cases/${kase.id}/packs`) }
    : stale ? { text: `Source material changed since approved version ${c.versions[0].version_no}. Check what changed, redraft if needed, then approve again.`, cta: "Review in AI drafting", go: () => goTo("ai", "Step 1") }
    : !c.evidence.length ? (hasDocs
      ? { text: `No evidence for ${c.ref} yet. Let the AI read your documents and point out the parts that prove it; you tick the ones to keep.`, cta: "Find evidence with AI", go: () => { goTo("ai", "Material"); setFinding(true); } }
      : { text: `No documents yet. Import the contract or correspondence first, then the AI can find the evidence for ${c.ref}.`, cta: "Import documents", go: () => nav(`/cases/${kase.id}/library/${firstLib}?import=1`) })
    : c.remedy_type !== "non_financial" && !c.reports.length && !(c.amount > 0) && !summarised ? { text: `${c.ref} is a money claim with no amount yet. Calculate it from the financial ledger first, so the AI summary can cite the figure.`, cta: "Calculate the amount", go: () => { goTo("ai", "Material"); setCalcing(true); } }
    : !summarised && !c.summary ? { text: `${c.ref} has evidence. Let the AI write the draft for you to check, or write the sections yourself on the Claim tab.`, cta: "Write the draft with AI", go: () => { goTo("ai", "Step 1"); start("summarise"); } }
    : summarised && !c.confirm_run ? { text: "Check what the AI summarised and confirm which evidence, notes and report the draft may use.", cta: "Confirm the inputs", go: () => goTo("ai", "Step 2") }
    : c.confirm_run && !c.draft_run ? { text: "Inputs are confirmed. Let AI draft the four sections.", cta: "Draft the claim", go: () => { goTo("ai", "Step 3"); start("draft"); } }
    : { text: "Read the amount, summary, detail and evidence on the Claim tab, adjust anything, then approve.", cta: "Review and approve", go: () => { goTo("claim"); setTimeout(() => document.querySelector(".sticky-actions")?.scrollIntoView({ behavior: "smooth", block: "end" }), 60); } };
  const steps = [
    ["AI summary", summarised], ["You checked it", !!c.confirm_run], ["AI draft", !!c.draft_run], ["Approved", c.versions.length > 0],
  ] as const;
  return (
    <div className="pad">
      <Link className="backlink" to={`/cases/${kase.id}/claims`}><ArrowLeft size={14} />Claims</Link>
      <div className="pagetitle">
        <div>
          <h1>{c.ref} · {c.title}</h1>
          <p className="muted row gap wrap">
            <span className={`badge ${c.status}`}>{label(c.status)}</span>
            <span>{label(c.remedy_type)}{c.amount != null ? ` · ${money(c.amount)} (${label(c.amount_status).toLowerCase()})` : ""}</span>
            {c.versions.length > 0 && <span>· approved version {c.versions[0].version_no}</span>}
          </p>
        </div>
        {/* An approved claim keeps its record: only claims never approved can go to the Trash (the server enforces this). */}
        {write && !c.versions.length && <button className="secondary del" onClick={del}>Delete</button>}
      </div>
      <ol className="stepper" aria-label="Claim progress">
        {steps.map(([t, done]) => <li key={t} className={done ? "done" : ""}>{done && <Check size={13} />}{t}</li>)}
      </ol>
      {next && write && (
        <div className="nextbar">
          <div><span className="nextlabel">Next step</span><span>{next.text}</span>
            {stale && <ul className="nextlist">{c.changes_since_approval.map((x: string) => <li key={x}>{x}</li>)}</ul>}</div>
          <div className="row gap wrap nextacts">
            {stale && staleRep && <button className="secondary" onClick={useLatest}>Use {staleRep.latest_ref} for the amount</button>}
            {stale && <button className="secondary" onClick={() => goTo("claim")}>Edit the claim</button>}
            <button onClick={next.go}>{next.cta}</button>
          </div>
        </div>
      )}
      {/* Viewers have no next-step bar, so they see what changed here. */}
      {stale && !write && (
        <div className="notice"><b><Alert size={15} /> Source material changed since approved version {c.versions[0].version_no}.</b> Review these before redrafting or approving again:
          <ul>{c.changes_since_approval.map((x: string) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      {!stale && staleRep && write && (
        <div className="notice row between gap wrap"><span><Alert size={15} /> The amount cites {staleRep.ref}, but the scenario has been re-run: {staleRep.latest_ref} is available.</span>
          <button className="sm" onClick={useLatest}>Use {staleRep.latest_ref}</button></div>
      )}
      <div className="tabs" role="tablist">
        {[["claim", "Claim"], ["ai", "AI drafting"], ["inputs", `Evidence (${c.evidence.length}) & notes (${c.notes.length})`], ["versions", `Approved versions (${c.versions.length})`]].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "tab on" : "tab"} onClick={() => setTab(k)}>{l}{((k === "claim" && formDirty) || (k === "ai" && aiDirty)) && <span className="warn-text small"> · unsaved</span>}</button>
        ))}
      </div>
      <div hidden={tab !== "claim"}><ClaimForm key={c.id} c={c} shown={tab === "claim"} onDirty={setFormDirty} onSaved={refresh} goAi={() => setTab("ai")} approveMain={!next || next.cta === "Review and approve"} /></div>
      <div hidden={tab !== "ai"}><AiFlow key={c.id} c={c} shown={tab === "ai"} formDirty={formDirty} onDirty={setAiDirty} onChange={refresh} goClaim={() => setTab("claim")} caseId={kase.id} firstLib={firstLib} caseEvidence={caseEvidence} finding={finding} setFinding={setFinding} calcing={calcing} setCalcing={setCalcing} kick={kick} /></div>
      {tab === "inputs" && (
        <div className="grid2 top">
          <div><div className="h3">Linked evidence</div>{c.evidence.map((e: any) => <EvidenceCard key={e.id} e={e} onChange={refresh} />)}{!c.evidence.length && <div className="empty small">No evidence linked yet. Extract passages from documents (or results from financial reports) and link them to {c.ref}.</div>}</div>
          <div><div className="h3">Strategy notes</div><p className="muted small nomt">Notes tagged to {c.ref} and notes for the whole dispute.</p>
            {c.notes.map((n: any) => <div key={n.id} className="card"><div className="row between gap"><b>{n.title}</b><span className={`badge ${n.status}`}>{label(n.status)}</span></div><p className="prewrap small notebody">{n.body}</p></div>)}
            {!c.notes.length && <div className="empty small">No notes yet. Add them in <Link to={`/cases/${kase.id}/strategy`}>Strategy &amp; Ideas</Link>.</div>}
          </div>
        </div>
      )}
      {tab === "versions" && (
        <div>{c.versions.map((v: any) => (
          <div key={v.id} className="card">
            <div className="row between"><span className="h3 nomb">Version {v.version_no}</span><span className="small muted">Approved {fmtDateTime(v.approved_at)}</span></div>
            <div className="small">Amount: {v.content.amount != null ? money(v.content.amount) : "non-financial"} ({label(v.content.amount_status).toLowerCase()}){v.content.amount_report_ref && <> from {v.content.amount_report_ref}: {v.content.amount_result_key}</>}</div>
            <dl className="dl small mt">
              <dt>Strategy notes</dt><dd>{v.inputs.notes.map((n: any) => `${n.title} (v${n.version_no})`).join(" · ") || "none"}</dd>
              <dt>Evidence</dt><dd>{v.inputs.evidence.map((e: any) => e.ref + (e.document_version ? ` (${e.document_version})` : "")).join(" · ") || "none"}</dd>
              <dt>Financial reports</dt><dd>{v.inputs.reports.map((r: any) => r.ref).join(" · ") || "none"}</dd>
            </dl>
            <details className="mt"><summary>Approved text</summary><CitedText text={`${v.content.summary}\n\n${v.content.detail}`} evidence={c.evidence} reports={c.reports} /></details>
          </div>
        ))}{!c.versions.length && <div className="empty">Not approved yet. Approve the claim on the Claim tab when its four sections are ready.</div>}</div>
      )}
    </div>
  );
}

/** Browsers without CSS field-sizing (Safari) get the same grow-with-text boxes: size them after each change. */
function useGrow(selector: string, dep: unknown) {
  useEffect(() => {
    if (CSS.supports("field-sizing", "content")) return;
    document.querySelectorAll<HTMLTextAreaElement>(selector).forEach((t) => {
      t.style.height = "auto";
      const cap = t.classList.contains("full") ? Infinity : 384;
      t.style.height = `${Math.min(t.scrollHeight + 2, cap)}px`;
    });
  }, [dep]);
}

const AMOUNT_FIELDS = ["amount", "amount_report_id", "amount_result_key"];

function ClaimForm({ c, shown, onDirty, onSaved, goAi, approveMain }: { shown: boolean; onDirty: (v: boolean) => void; c: any; onSaved: () => void; goAi: () => void; approveMain: boolean }) {
  const confirm = useConfirm();
  const { kase } = useCase();
  const write = canWrite(kase.role);
  const init = () => ({ ...c, attached_evidence: JSON.parse(c.attached_evidence || "[]") });
  const [f, setF] = useState<any>(init);
  const now = useRef(f);
  now.current = f;
  // Fields changed since the last save. A reload of the claim (evidence linked, a report run) keeps these and refreshes the rest.
  const [touched, setTouched] = useState<string[]>([]);
  const dirty = touched.length > 0;
  const edit = (patch: any) => { setF((x: any) => ({ ...x, ...patch })); setTouched((t) => [...new Set([...t, ...Object.keys(patch)])]); };
  useEffect(() => onDirty(dirty), [dirty]);
  useGrow(".claimform textarea", shown && f);
  const [msg, setMsg] = useState("");
  const { busy, err, setErr, run } = useAction();
  const last = useRef(c);
  // The version of the claim this form shows. Sent with a save, so the server can refuse to write over a colleague's newer text.
  const seen = useRef<string>(c.updated_at);
  useEffect(() => {
    if (last.current === c) return;
    const was = last.current;
    last.current = c;
    // What the person just asked for on the AI tab wins over older typing: a new draft replaces the text, a new calculation the amount.
    const amountMoved = AMOUNT_FIELDS.some((k) => was[k] !== c[k]);
    const keep = c.draft_run?.id !== was.draft_run?.id ? [] : touched.filter((k) => !(amountMoved && AMOUNT_FIELDS.includes(k)));
    setTouched(keep);
    if (!keep.some((k) => was[k] !== c[k])) seen.current = c.updated_at;
    setF((x: any) => ({ ...init(), ...Object.fromEntries(keep.map((k) => [k, x[k]])) }));
  }, [c]);
  // Typing that went on while the save was under way is still unsaved.
  const markSaved = (sent: any) => setTouched(Object.keys(sent).filter((k) => now.current[k] !== sent[k]));
  const set = (k: string) => (e: any) => { edit({ [k]: e.target.value }); setMsg(""); };
  const body = () => ({
    title: f.title, remedy_type: f.remedy_type, amount: f.amount === "" || f.amount == null ? null : Number(f.amount), amount_basis: f.amount_basis, amount_status: f.amount_status, remedy_text: f.remedy_text,
    relation_type: f.relation_type, relation_claim_id: f.relation_claim_id ? Number(f.relation_claim_id) : null, relation_note: f.relation_note, summary: f.summary, detail: f.detail, attached_evidence: f.attached_evidence,
    amount_report_id: f.amount_report_id ? Number(f.amount_report_id) : null, amount_result_key: f.amount_report_id ? f.amount_result_key || "result" : null,
  });
  const send = async () => { seen.current = (await api(`/claims/${c.id}`, { method: "PATCH", body: { ...body(), seen: seen.current } })).updated_at; };
  const save = () => run(async () => { await send(); markSaved(f); setMsg("Changes saved."); onSaved(); });
  const fin = f.remedy_type !== "non_financial";
  const approve = async () => {
    if (!f.summary?.trim() || !f.detail?.trim()) { setMsg(""); setErr("Write the Summary and Detail sections before approving."); return; }
    const v = (c.versions[0]?.version_no || 0) + 1;
    // A money claim needs its amount: without one the pack would show it as $0.00. The server refuses it too.
    const amt = f.amount === "" || f.amount == null ? null : Number(f.amount);
    if (fin && (amt == null || !(amt > 0))) {
      const go = await confirm({ title: amt == null ? `${c.ref} has no amount yet` : `${c.ref} needs an amount above zero`,
        body: <>This is a money claim, so it cannot be approved without the amount claimed: the dispute pack would show it as $0.00. Enter the amount, or calculate it from the ledger on the AI drafting tab. If the claim is not about money, change <b>What are you asking for?</b></>,
        confirmLabel: "Enter the amount", cancelLabel: "Not now" });
      if (go) setTimeout(() => { const el = document.getElementById("claim-amount") as HTMLInputElement | null; el?.scrollIntoView({ block: "center" }); el?.focus(); }, 50);
      return;
    }
    if (!(await confirm({ title: `Approve ${c.ref} as version ${v}?`, body: "The text and the exact versions of the evidence, notes and reports it relies on are recorded, and this version can be issued in the dispute pack.", confirmLabel: `Approve version ${v}` }))) return;
    run(async () => {
      await send();
      const r = await api(`/claims/${c.id}/approve`, { body: { amount_status: f.amount_status, seen: seen.current } });
      markSaved(f); setMsg(`Approved as version ${r.version_no}.`); onSaved();
    });
  };
  const rep = c.reports.find((r: any) => r.id === Number(f.amount_report_id));
  const empty = !f.summary && !f.detail;
  return (
    <div className="claimform">
      {empty && write && <div className="tipbox">Write the sections below yourself, or let <button className="link" onClick={goAi}>AI drafting</button> summarise your notes and evidence and draft them for you.</div>}
      <section className="card">
        <div className="h3">1. Claim amount and remedy</div>
        <div className="grid3">
          <label className="block">What are you asking for?<select disabled={!write} value={f.remedy_type} onChange={set("remedy_type")}><option value="financial">Money</option><option value="non_financial">Something other than money (e.g. more time)</option><option value="both">Money and something else</option></select></label>
          {fin && <label className="block">Amount claimed (NZD)<input id="claim-amount" disabled={!write} type="number" step="0.01" min="0.01" inputMode="decimal" value={f.amount ?? ""} onChange={set("amount")} /></label>}
          {fin && <label className="block">Is the amount final?<Help>Choose Estimate while the figure can still change, for example while interest is still adding up. Choose Final when it is the exact amount you claim.</Help><select disabled={!write} value={f.amount_status} onChange={set("amount_status")}><option value="provisional">Estimate, may still change</option><option value="confirmed">Final</option></select></label>}
          {fin && <label className="block">Where the amount comes from<Help>The calculation (financial report) that produced this figure. Linking it lets the pack show how the figure was worked out, and warns you if the calculation is run again.</Help><select disabled={!write} value={f.amount_report_id ?? ""} onChange={(e) => { const r = c.reports.find((x: any) => x.id === Number(e.target.value)); edit({ amount_report_id: e.target.value, amount_result_key: "result", amount: r ? r.result : f.amount }); }}><option value="">Typed in by hand</option>{c.reports.map((r: any) => <option key={r.id} value={r.id}>{r.ref} ({r.scenario})</option>)}</select></label>}
          {fin && rep && <label className="block">Report line<select disabled={!write} value={f.amount_result_key ?? "result"} onChange={(e) => { const l = rep.snapshot.calculation.find((x: any) => x.key === e.target.value); edit({ amount_result_key: e.target.value, amount: l ? l.value : f.amount }); }}>{rep.snapshot.calculation.map((l: any) => <option key={l.key} value={l.key}>{l.label}: {money(l.value)}</option>)}</select></label>}
        </div>
        {fin && !c.reports.length && <div className="hint">Tip: run a <Link to={`/cases/${kase.id}/scenarios`}>financial scenario</Link> and link the amount to its report so the figure is traceable.</div>}
        {rep?.newer_version_available && <div className="small warn-text"><Alert size={13} /> This claim cites {rep.ref}; {rep.latest_ref} is available. The amount stays on {rep.ref} unless you select the newer version.</div>}
        {fin && <label className="block">How the amount was worked out<textarea disabled={!write} rows={2} value={f.amount_basis ?? ""} onChange={set("amount_basis")} /></label>}
        <label className="block">What you want the other side to do{f.remedy_type !== "financial" ? " (for example, give more time)" : " (for example, pay this amount by a date)"}<textarea disabled={!write} rows={2} value={f.remedy_text ?? ""} onChange={set("remedy_text")} /></label>
        <div className="grid3">
          <label className="block">Does it overlap another claim?<Help>Most claims stand alone and add to the total. If this claim asks for some of the same money as another claim, or is a fallback in case another claim fails, it is not added to the total twice.</Help><select disabled={!write} value={f.relation_type} onChange={set("relation_type")}><option value="independent">No, it stands alone (adds to the total)</option><option value="overlaps">Yes, it asks for some of the same money</option><option value="alternative">It is a fallback if another claim fails</option></select></label>
          {f.relation_type !== "independent" && <>
            <label className="block">Which claim<select disabled={!write} value={f.relation_claim_id ?? ""} onChange={set("relation_claim_id")}><option value="">Choose…</option>{kase.claims.filter((x: any) => x.id !== c.id).map((x: any) => <option key={x.id} value={x.id}>{x.ref} {x.title}</option>)}</select></label>
            <label className="block">How they relate<input disabled={!write} value={f.relation_note ?? ""} onChange={set("relation_note")} /></label>
          </>}
        </div>
      </section>
      <section className="card">
        <div className="h3">2. Summary</div>
        <p className="hint nomt">In a few sentences: what happened, why you are entitled to it, and what you want. To point to proof, type its number in square brackets, like [EV-001].</p>
        <textarea aria-label="Summary" disabled={!write} rows={4} value={f.summary ?? ""} onChange={set("summary")} />
        {f.summary && <div className="preview"><div className="previewlabel">Preview with citations</div><CitedText text={f.summary} evidence={c.evidence} reports={c.reports} /></div>}
      </section>
      <section className="card">
        <div className="h3">3. Detail</div>
        <p className="hint nomt">The full story: the facts in date order, the contract clauses you rely on and your reasoning. Say who said anything the other side disputes. Where proof is still missing, write [GAP: what is missing].</p>
        <textarea aria-label="Detail" className="full" disabled={!write} rows={12} value={f.detail ?? ""} onChange={set("detail")} />
        {f.detail && <div className="preview"><div className="previewlabel">Preview with citations</div><CitedText text={f.detail} evidence={c.evidence} reports={c.reports} /></div>}
      </section>
      <section className="card">
        <div className="h3">4. Attached evidence</div>
        <table className="tbl compact attached">
          <thead><tr><th>Evidence</th><th>Point it addresses</th><th>Relation</th></tr></thead>
          <tbody>{f.attached_evidence.map((a: any, i: number) => {
            const e = c.evidence.find((x: any) => x.ref === a.ref);
            return <tr key={i}><td>{e ? <Citation e={e} /> : a.ref}</td><td>{a.point}</td><td><span className={`rel ${a.relation}`}>{label(a.relation)}</span></td></tr>;
          })}
          {!f.attached_evidence.length && <tr><td colSpan={3} className="muted small">Filled in by the AI draft step from the confirmed evidence. Linked evidence is listed on the Evidence tab.</td></tr>}</tbody>
        </table>
      </section>
      {write && (
        <div className="sticky-actions">
          <div className="row gap">
            <button className="secondary" disabled={busy || !dirty} onClick={save}>{busy ? "Saving…" : "Save changes"}</button>
            {/* Yellow only when approving is the next step; otherwise the Next step button above is the main action. */}
            <button className={approveMain ? "" : "secondary"} disabled={busy} onClick={approve}><Check size={15} />{c.versions.length ? "Approve new version" : "Approve claim"}</button>
            <span className="small" role="status">{dirty ? <span className="warn-text">Unsaved changes</span> : msg}</span>
          </div>
          <ErrorBox msg={err} />
        </div>
      )}
    </div>
  );
}

/** What the AI will read for this claim, with a way to add each kind. Summarise needs at least one evidence item. */
/** What the AI will read for this claim. Linking evidence and writing a note happen here in a modal;
 *  marking a new passage and running a calculation need their own pages, so those buttons say where they go. */
function Materials({ c, caseId, firstLib, caseEvidence, write, onChange, finding, setFinding, calcing, setCalcing, noting, setNoting }: { noting: boolean; setNoting: (v: boolean) => void; calcing: boolean; setCalcing: (v: boolean) => void; c: any; caseId: number; firstLib: string; caseEvidence: number; write: boolean; onChange: () => void; finding: boolean; setFinding: (v: boolean) => void }) {
  const [opened, setOpen] = useState<"" | "evidence" | "note" | "find" | "calc">("");
  // The Next step button can open the finder from outside this box.
  const open = finding ? "find" : calcing ? "calc" : noting ? "note" : opened;
  const close = () => { setOpen(""); setFinding(false); setCalcing(false); setNoting(false); };
  const financial = c.remedy_type !== "non_financial";
  const canLink = caseEvidence > c.evidence.length;
  const task = () => startClaimTask({ caseId, claimId: c.id, ref: c.ref, title: c.title });
  const items: { n: number; label: string; need: boolean; act: React.ReactNode; hint?: string }[] = [
    { n: c.evidence.length, label: "evidence", need: true,
      act: canLink ? <button className="secondary sm" onClick={() => setOpen("evidence")}><Plus size={14} />Link evidence</button>
        : <Link className="btn secondary sm" onClick={task} to={`/cases/${caseId}/library/${firstLib}`}>Mark evidence in a document<ChevronRight size={14} /></Link>,
      hint: canLink ? undefined : "Opens the documents: select a passage there and link it to " + c.ref + "." },
    { n: c.notes.length, label: "strategy notes", need: false, act: <button className="secondary sm" onClick={() => setOpen("note")}><Plus size={14} />Write a note</button> },
    ...(financial ? [{ n: c.reports.length, label: "financial reports", need: false,
      act: <button className="secondary sm" onClick={() => setOpen("calc")}><Plus size={14} />Calculate the amount</button>,
      hint: "Works out the amount from your imported spreadsheet and puts it on the claim." }] : []),
  ];
  const done = () => { close(); onChange(); };
  return (
    <section className={`card materials ${c.evidence.length ? "" : "missing"}`}>
      <div className="h3 nomb">Material for {c.ref}</div>
      <div className="muted small">The AI reads only this. {c.evidence.length ? "Add more before summarising if something is missing." : "Link at least one evidence item before you summarise."}</div>
      {write && <div className="ai-find">
        <div><b>Let AI find the evidence for you.</b> <span className="muted">It reads every document in this case and points out the parts about {c.ref}. You tick the ones to keep.</span></div>
        <button className={c.evidence.length ? "secondary sm" : "sm"} onClick={() => setOpen("find")}>Find evidence with AI</button>
      </div>}
      <ul className="mat-list">
        {items.map((m) => (
          <li key={m.label} className={m.n ? "has" : m.need ? "need" : ""}>
            <span className="mat-n">{m.n}</span><span className="mat-l">{m.label}{m.need && !m.n ? <span className="mat-req"> required</span> : !m.need && !m.n ? <span className="muted"> optional</span> : null}</span>
            {write && <div className="mat-act">{m.act}{m.hint && <span className="muted small">{m.hint}</span>}</div>}
          </li>
        ))}
      </ul>
      {open === "evidence" && <LinkEvidenceModal c={c} caseId={caseId} onClose={close} onDone={done} />}
      {open === "find" && <FindEvidenceModal c={c} caseId={caseId} onClose={close} onDone={done} />}
      {open === "calc" && <CalcModal c={c} caseId={caseId} onClose={close} onDone={done} />}
      {open === "note" && <NoteModal c={c} caseId={caseId} onClose={close} onDone={done} />}
    </section>
  );
}

/** AI reads every document in the case for this claim; the user ticks the passages to keep and they are saved as evidence linked to the claim. */

function FindEvidenceModal({ c, caseId, onClose, onDone }: { c: any; caseId: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [res, setRes] = useState<any>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    api(`/claims/${c.id}/find-evidence`, { method: "POST" })
      .then((r) => { setRes(r); setPick(new Set(r.results.flatMap((d: any) => d.passages.map((_: any, i: number) => `${d.document.id}:${i}`)))); })
      .catch((x) => setErr(x.message));
  }, [c.id]);
  const key = (d: any, i: number) => `${d.document.id}:${i}`;
  const toggle = (k: string) => { const n = new Set(pick); n.has(k) ? n.delete(k) : n.add(k); setPick(n); };
  const save = async () => {
    setBusy(true); setErr("");
    let n = 0;
    try {
      for (const d of res.results) for (const [i, p] of d.passages.entries()) {
        if (!pick.has(key(d, i))) continue;
        await api(`/cases/${caseId}/evidence`, { body: { document_id: d.document.id, page: p.page, start: p.start, end: p.end, extract: p.extract, explanation: p.why, links: [{ claim_id: c.id, point: p.why, relation: p.relation }] } });
        n++;
      }
      toast(`${n} evidence ${n === 1 ? "item" : "items"} saved and linked to ${c.ref}.`); onDone();
    } catch (x: any) { setErr(n ? `${n} saved, then: ${x.message}` : x.message); setBusy(false); if (n) onDone(); }
  };
  const total = res?.results.reduce((n: number, d: any) => n + d.passages.length, 0) ?? 0;
  return (
    <Modal title={`Find evidence for ${c.ref}`} description={res ? `Searched ${res.documents === 1 ? "1 document" : `all ${res.documents} documents`}${res.partial ? ` (${res.partial.of} pages) and read the ${res.partial.pages} pages that match ${c.ref} best` : ""}. Untick anything that does not fit, then save.` : "The AI is reading your documents. This takes a few seconds."} size="lg" busy={busy} onClose={onClose} onSubmit={save}
      footer={<><Button variant="secondary" type="button" onClick={onClose}>Cancel</Button>{total > 0 && <Button type="submit" loading={busy} disabled={!pick.size}>Save {pick.size} as evidence</Button>}</>}>
      <ErrorBox msg={err} />
      {!res && !err && <div className="finding" role="status"><span className="spinner" aria-hidden="true" />Reading the documents…</div>}
      {res?.missed > 0 && <div className="notice small" role="status"><Alert size={14} /> Part of the documents could not be read this time, so some passages may be missing. Open this again to retry.</div>}
      {res && !total && <div className="empty small">Nothing in the documents seems to be about {c.ref}. You can still open a document and select a passage yourself.</div>}
      {res?.results.map((d: any) => (
        <fieldset key={d.document.id} className="pick-list"><legend>{d.document.title}</legend>
          {d.passages.map((p: any, i: number) => (
            <label key={i} className="chk"><input type="checkbox" checked={pick.has(key(d, i))} onChange={() => toggle(key(d, i))} />
              <span><span className="pick-quote">"{p.extract.length > 300 ? p.extract.slice(0, 300) + "…" : p.extract}"</span>
                <span className="pick-extract">{p.why} <span className={`rel ${p.relation}`}>{label(p.relation)}</span> · page {p.page}</span></span></label>
          ))}
        </fieldset>
      ))}
      {res?.engine === "offline-template" && total > 0 && <div className="small muted">Found by matching words, because AI is not in use for this case. Check each one carefully.</div>}
    </Modal>
  );
}

/** AI reads the case documents and suggests claims; the user ticks which to create. */
function SuggestClaimsModal({ caseId, onClose, onDone }: { caseId: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [res, setRes] = useState<any>(null);
  const [pick, setPick] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    api(`/cases/${caseId}/suggest-claims`, { method: "POST" })
      .then((r) => { setRes(r); setPick(r.claims.map((_: any, i: number) => i)); })
      .catch((x) => setErr(x.message));
  }, [caseId]);
  const save = async () => {
    setBusy(true); setErr("");
    let n = 0;
    try {
      for (const i of pick) { const s = res.claims[i]; await api(`/cases/${caseId}/claims`, { body: { title: s.title, remedy_type: s.remedy_type } }); n++; }
      toast(`${n} ${n === 1 ? "claim" : "claims"} added. Open each one to find its evidence and draft it.`); onDone();
    } catch (x: any) { setErr(n ? `${n} added, then: ${x.message}` : x.message); setBusy(false); if (n) onDone(); }
  };
  const offline = res?.engine === "offline-template";
  return (
    <Modal title="Suggested claims" description={res ? (offline ? "" : `Searched ${res.documents} ${res.documents === 1 ? "document" : "documents"}. Untick anything you do not want to claim, then add the rest.`) : "The AI is reading your documents. This takes a few seconds."} size="lg" busy={busy} onClose={onClose} onSubmit={save}
      footer={<><Button variant="secondary" type="button" onClick={onClose}>Cancel</Button>{res?.claims.length > 0 && <Button type="submit" loading={busy} disabled={!pick.length}>Add {pick.length} {pick.length === 1 ? "claim" : "claims"}</Button>}</>}>
      <ErrorBox msg={err} />
      {!res && !err && <div className="finding" role="status"><span className="spinner" aria-hidden="true" />Reading the documents…</div>}
      {offline && <div className="empty small">AI is not in use for this case, so it cannot suggest claims. Create them yourself with New claim.</div>}
      {res && !offline && !res.claims.length && <div className="empty small">The documents do not point to any new claim. You can still create one yourself with New claim.</div>}
      {res?.claims.length > 0 && <fieldset className="pick-list"><legend>Claims you could make</legend>
        {res.claims.map((s: any, i: number) => (
          <label key={i} className="chk"><input type="checkbox" checked={pick.includes(i)} onChange={() => setPick(pick.includes(i) ? pick.filter((x) => x !== i) : [...pick, i])} />
            <span><span className="pick-quote"><b>{s.title}</b> <span className="muted small">· {label(s.remedy_type)}</span></span><span className="pick-extract">{s.why}</span></span></label>
        ))}
      </fieldset>}
    </Modal>
  );
}

/** Works out the claim amount from the case ledger in one step: saves a calculation, runs it, cites its result as evidence and puts it on the claim. */
function CalcModal({ c, caseId, onClose, onDone }: { c: any; caseId: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [data, , loadErr] = useLoad<any>(() => api(`/cases/${caseId}/financial`), [caseId]);
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const cats: string[] = data?.categories.map((x: any) => x.category) ?? [];
  const dates: string[] = data?.transactions.map((t: any) => t.tx_date).sort() ?? [];
  useEffect(() => {
    if (!data || f) return;
    setF({ kind: "unpaid", add: guess(cats, "claim", "invoice", "certif"), less: guess(cats, "payment", "paid", "receipt"), delay: guess(cats, "delay", "prolong"), days: 1,
      interest: false, rate: 10, from: dates[dates.length - 1] ?? "", to: new Date().toISOString().slice(0, 10) });
  }, [data]);
  const sum = (k: string) => data?.categories.find((x: any) => x.category === k)?.total ?? 0;
  // Payments may be recorded as negative amounts; what was paid always comes off (the server does the same).
  const paid = f?.less ? Math.abs(sum(f.less)) : 0;
  const preview = !f ? 0 : f.kind === "delay" ? sum(f.delay) * (Number(f.days) || 0) : sum(f.add) - paid;
  const save = async () => {
    setBusy(true); setErr("");
    try {
      const lines = f.kind === "delay" ? [{ key: "delay", label: "Delay costs", category: f.delay, multiplier: Number(f.days) || 1 }] : [{ key: "charged", label: `${cat(f.add)} (charged)`, category: f.add, multiplier: 1 }];
      const less = f.kind === "unpaid" && f.less ? [{ key: "paid", label: `${cat(f.less)} (already paid)`, category: f.less }] : [];
      const interest = f.kind === "unpaid" && f.interest ? { rate_pa: Number(f.rate), from: f.from, to: f.to, basis: "" } : null;
      const config = { period: { from: dates[0], to: dates[dates.length - 1] }, lines, less, adjustments: [], interest, assumptions: [] };
      const sc = await api(`/cases/${caseId}/scenarios`, { body: { name: `${c.ref}: ${f.kind === "delay" ? "delay costs" : "unpaid amount"}`, description: `Calculated from the claim page for ${c.ref}.`, config } });
      const rep = await api(`/scenarios/${sc.id}/run`, { method: "POST" });
      if (!(rep.result > 0)) throw new Error(`The calculation came to ${money(rep.result)}, so it was not set as the amount for ${c.ref}. It is kept in Financial scenarios (${rep.ref}) if you want to check it.`);
      await api(`/cases/${caseId}/evidence`, { body: { report_id: rep.id, scope: "result", key: "result", explanation: `The amount claimed in ${c.ref}.`, links: [{ claim_id: c.id, point: "The amount claimed", relation: "supports" }] } });
      await api(`/claims/${c.id}`, { method: "PATCH", body: { amount: rep.result, amount_report_id: rep.id, amount_result_key: "result" } });
      toast(`${money(rep.result)} calculated (${rep.ref}) and set as the amount for ${c.ref}.`); onDone();
    } catch (x: any) { setErr(x.message); setBusy(false); }
  };
  const opts = cats.map((k) => ({ value: k, label: `${cat(k)} (${money(sum(k))})` }));
  // A claim is for money owed: nothing or less than nothing is not a claim amount.
  const notPositive = !!f && (f.kind === "delay" ? !!f.delay && Number(f.days) > 0 : !!f.add) && !(preview > 0);
  const ready = f && (f.kind === "delay" ? f.delay && Number(f.days) > 0 : f.add) && dates.length && !notPositive;
  return (
    <Modal title={`Calculate the amount for ${c.ref}`} description="Uses the entries in your imported spreadsheet. The calculation is saved, so the dispute pack can show how the figure was worked out." busy={busy} onClose={onClose} onSubmit={save}
      footer={data?.categories.length ? <><Button variant="secondary" type="button" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={!ready}>{notPositive ? "Nothing to claim" : <>Use {money(preview)}{f?.interest && f.kind === "unpaid" ? " + interest" : ""} for {c.ref}</>}</Button></> : undefined}>
      <ErrorBox msg={err || loadErr || ""} />
      {!data && !loadErr && <SkeletonLines lines={5} />}
      {data && !data.categories.length && <div className="empty small">No amounts to work from yet. Import a spreadsheet (CSV) of invoices and payments into <Link to={`/cases/${caseId}/library/financial?import=1`}>Financial ledger</Link> first.</div>}
      {f && data.categories.length > 0 && <>
        <div className="templates" role="radiogroup" aria-label="What to calculate">
          {[["unpaid", "Unpaid money", "What was charged, minus what was already paid."], ["delay", "Delay costs", "A daily cost times the number of days of delay."]].map(([k, t, b]) => (
            <button key={k} type="button" role="radio" aria-checked={f.kind === k} className={`template ${f.kind === k ? "on" : ""}`} onClick={() => setF({ ...f, kind: k })}><span className="tpl-title">{t}</span><span className="tpl-body">{b}</span></button>
          ))}
        </div>
        {f.kind === "unpaid" ? <>
          <Field label="What was charged?"><Select value={f.add} onChange={(e) => setF({ ...f, add: e.target.value, less: "" })} placeholder="Choose…" options={opts} /></Field>
          <Field label="What was already paid?" optional><Select value={f.less} onChange={(e) => setF({ ...f, less: e.target.value })} placeholder="Nothing paid" options={opts} /></Field>
          <label className="chk"><input type="checkbox" checked={f.interest} onChange={(e) => setF({ ...f, interest: e.target.checked })} /> Add interest on the unpaid amount</label>
          {f.interest && <div className="grid3">
            <Field label="Rate (% a year)"><Input type="number" min="0" step="0.01" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></Field>
            <Field label="From"><DateInput value={f.from} onChange={(v: string) => setF({ ...f, from: v })} /></Field>
            <Field label="To"><DateInput value={f.to} onChange={(v: string) => setF({ ...f, to: v })} /></Field>
          </div>}
        </> : <>
          <Field label="Daily delay cost"><Select value={f.delay} onChange={(e) => setF({ ...f, delay: e.target.value })} placeholder="Choose…" options={opts} /></Field>
          <Field label="Number of days of delay"><Input type="number" min="1" step="1" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} /></Field>
        </>}
        <div className="calc-preview">
          {f.kind === "unpaid" ? <span>{money(sum(f.add))} charged{f.less ? <> − {money(paid)} paid</> : null}{f.interest ? " + interest" : ""}</span> : <span>{money(sum(f.delay))} × {Number(f.days) || 0} days</span>}
          <b>= {money(preview)}{f.interest && f.kind === "unpaid" ? " + interest" : ""}</b>
        </div>
        {notPositive && <div className="error small" role="alert">{f.kind === "delay"
          ? `This comes to ${money(preview)}. Choose a daily cost category with a total above zero.`
          : f.less === f.add ? "What was charged and what was already paid are the same entries, so nothing is left to claim. Choose a different category for one of them."
          : `What was already paid (${money(paid)}) is the same as or more than what was charged (${money(sum(f.add))}), so nothing is left to claim. Check the two categories.`}</div>}
        <div className="small muted">Covers every entry from {fmtDate(dates[0])} to {fmtDate(dates[dates.length - 1])}. For anything more detailed, use <Link to={`/cases/${caseId}/scenarios`}>Financial scenarios</Link>.</div>
      </>}
    </Modal>
  );
}

/** Link evidence already in the case to this claim, without leaving the claim. */
function LinkEvidenceModal({ c, caseId, onClose, onDone }: { c: any; caseId: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [all] = useLoad<any[]>(() => api(`/cases/${caseId}/evidence`), [caseId]);
  const [pick, setPick] = useState<number[]>([]);
  const [point, setPoint] = useState("");
  const [relation, setRelation] = useState("supports");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const linked = new Set(c.evidence.map((e: any) => e.id));
  const free = (all || []).filter((e) => !linked.has(e.id));
  const save = async () => {
    if (!pick.length) return setErr("Tick at least one evidence item.");
    if (!point.trim()) return setErr("Say which point of the claim this evidence addresses.");
    setBusy(true); setErr("");
    try {
      for (const id of pick) await api(`/evidence/${id}/links`, { method: "POST", body: { claim_id: c.id, point, relation } });
      toast(`${pick.length} evidence ${pick.length === 1 ? "item" : "items"} linked to ${c.ref}.`); onDone();
    } catch (x: any) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal title={`Link evidence to ${c.ref}`} description="Pick evidence already marked in this case. To mark a new passage, open the document instead." size="lg" busy={busy} onClose={onClose} onSubmit={save}
      footer={<><Button variant="secondary" type="button" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Link {pick.length || ""} {pick.length === 1 ? "item" : "items"}</Button></>}>
      <ErrorBox msg={err} />
      {!all ? <SkeletonLines lines={4} /> : !free.length ? <div className="empty small">Every evidence item in this case is already linked to {c.ref}.</div> : (
        <fieldset className="pick-list"><legend>Evidence in this case</legend>
          {free.map((e) => (
            <label key={e.id} className="chk"><input type="checkbox" checked={pick.includes(e.id)} onChange={() => setPick(pick.includes(e.id) ? pick.filter((x) => x !== e.id) : [...pick, e.id])} />
              <span><b>{e.ref}</b> <span className="muted">{e.citation.replace(/^EV-\d+: /, "")}</span>{e.extract && <span className="pick-extract">"{e.extract.slice(0, 220)}{e.extract.length > 220 ? "…" : ""}"</span>}</span></label>
          ))}
        </fieldset>
      )}
      <Field label="Point it addresses" hint={`The part of ${c.ref} this evidence proves or answers, e.g. "Payment claim 7 was served on 3 May".`} required>
        <Input value={point} maxLength={1000} onChange={(e) => setPoint(e.target.value)} />
      </Field>
      <Field label="Relation">
        <Select value={relation} onChange={(e) => setRelation(e.target.value)} options={[{ value: "supports", label: "Supports the claim" }, { value: "contradicts", label: "Contradicts the claim" }, { value: "context", label: "Context only" }]} />
      </Field>
    </Modal>
  );
}

/** A strategy note tagged to this claim, written without leaving the claim. */
function NoteModal({ c, caseId, onClose, onDone }: { c: any; caseId: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ title: "", body: "", note_type: "argument" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    if (!f.title.trim()) return setErr("Give the note a title.");
    setBusy(true); setErr("");
    try { await api(`/cases/${caseId}/notes`, { method: "POST", body: { ...f, claim_ids: [c.id] } }); toast(`Note added to ${c.ref}.`); onDone(); }
    catch (x: any) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal title={`Strategy note for ${c.ref}`} description="Your argument, a counterargument to answer or an open question. The AI reads it when it summarises." busy={busy} onClose={onClose} onSubmit={save}
      footer={<><Button variant="secondary" type="button" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Add note</Button></>}>
      <ErrorBox msg={err} />
      <Field label="Type">
        <Select value={f.note_type} onChange={(e) => setF({ ...f, note_type: e.target.value })} options={[{ value: "argument", label: "Argument" }, { value: "counterargument", label: "Counterargument" }, { value: "question", label: "Question" }, { value: "note", label: "Note" }]} />
      </Field>
      <Field label="Title" required><Input value={f.title} maxLength={500} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <Field label="Note"><Textarea rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
    </Modal>
  );
}

/** Shown inside a step's card while the AI works on it: what it is reading, and a placeholder for the result. */
function Working({ text }: { text: string }) {
  return (
    <div className="ai-working mt">
      <div className="ai-working-line" role="status"><span className="spin" aria-hidden="true" />{text}</div>
      <SkeletonLines lines={4} label={text} />
    </div>
  );
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function AiFlow({ c, shown, formDirty, onDirty, onChange, goClaim, caseId, firstLib, caseEvidence, finding, setFinding, calcing, setCalcing, kick }: { shown: boolean; formDirty: boolean; onDirty: (v: boolean) => void; kick: { stage: "summarise" | "draft"; n: number } | null; calcing: boolean; setCalcing: (v: boolean) => void; c: any; onChange: () => void; goClaim: () => void; caseId: number; firstLib: string; caseEvidence: number; finding: boolean; setFinding: (v: boolean) => void }) {
  const confirm = useConfirm();
  const { kase } = useCase();
  const write = canWrite(kase.role);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const s = c.summary_run?.output;
  const summarised = !!s && (c.summary_run.inputs?.evidence?.length ?? 0) > 0;
  const [conf, setConf] = useState<any>(null);
  // Typed here and not confirmed yet: kept when the claim reloads, until it is confirmed.
  const [typed, setTyped] = useState<string[]>([]);
  const type = (patch: any) => { setConf((x: any) => ({ ...x, ...patch })); setTyped((t) => [...new Set([...t, ...Object.keys(patch)])]); };
  useEffect(() => onDirty(typed.length > 0), [typed]);
  useEffect(() => {
    const prev = c.confirm_run?.output;
    setConf((x: any) => ({
      summary: prev?.summary ?? s?.proposed_position ?? "",
      principal: prev?.principal ?? "",
      alternatives: prev?.alternatives?.join("\n") ?? "",
      note_ids: prev?.note_ids ?? c.notes.filter((n: any) => n.status !== "set_aside").map((n: any) => n.id),
      evidence_ids: prev?.evidence_ids ?? c.evidence.map((e: any) => e.id),
      report_ids: prev?.report_ids ?? c.reports.map((r: any) => r.id),
      amount_report_id: prev?.amount_report_id ?? c.amount_report_id ?? (c.reports.find((r: any) => r.ref === s?.proposed_calculation?.report_ref)?.id ?? ""),
      amount_result_key: prev?.amount_result_key ?? c.amount_result_key ?? s?.proposed_calculation?.result_key ?? "result",
      ...Object.fromEntries(typed.map((k) => [k, x[k]])),
    }));
  }, [c]);
  const go = async (stage: string, body?: any) => {
    setBusy(stage); setErr("");
    try { await api(`/claims/${c.id}/${stage}`, { method: "POST", body }); if (stage === "confirm") setTyped([]); onChange(); } catch (e: any) { setErr(e.message); }
    setBusy("");
  };
  const ai = useAiOn();
  const [noting, setNoting] = useState(false);
  const draft = async () => { if (!(c.summary || c.detail || formDirty) || (await confirm({ title: "Replace the current claim text?", body: `Drafting replaces the amount, summary, detail and attached evidence on the Claim tab. ${formDirty ? "What you typed there and have not saved is lost too. " : ""}Approved versions are not affected.`, confirmLabel: "Draft again" }))) go("draft"); };
  // The next-step button runs the step it names, not only scrolls to it.
  useEffect(() => {
    if (!kick || !write || busy) return;
    if (kick.stage === "summarise" && c.evidence.length) { setJumpFrom(c.summary_run?.id ?? 0); go("summarise"); }
    if (kick.stage === "draft" && c.confirm_run) draft();
  }, [kick]);
  const [argsBusy, setArgsBusy] = useState(false);
  const suggestArgs = async () => {
    setArgsBusy(true); setErr("");
    try { const r = await api(`/claims/${c.id}/ai-arguments`, { method: "POST" }); type({ principal: r.principal, alternatives: r.alternatives.join("\n") }); }
    catch (x: any) { setErr(x.message); }
    setArgsBusy(false);
  };
  const toggle = (k: string, id: number) => setConf({ ...conf, [k]: conf[k].includes(id) ? conf[k].filter((x: number) => x !== id) : [...conf[k], id] });
  // After the AI summary the page moves to Confirm: a person chooses what the draft may use (the brief), then writes it in step 3.
  const toConfirm = () => setTimeout(() => document.getElementById("step-confirm")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  useEffect(() => { if (new URLSearchParams(location.search).get("step") === "confirm") toConfirm(); }, []);
  // Move once the new summary has loaded, not when the request returns (the page re-renders with it).
  const [jumpFrom, setJumpFrom] = useState<number | null>(null);
  useEffect(() => { if (jumpFrom !== null && (c.summary_run?.id ?? 0) !== jumpFrom) { setJumpFrom(null); toConfirm(); } }, [c.summary_run?.id]);
  useGrow("#step-confirm textarea", shown && conf);
  if (!conf) return null;
  const financial = c.remedy_type !== "non_financial";
  // A money claim with no report and no amount: the summary would only say "no figure", so offer the calculation first.
  const calcFirst = financial && !c.reports.length && !(c.amount > 0);
  const rep = c.reports.find((r: any) => r.id === Number(conf.amount_report_id));
  const d = c.draft_run;
  // Each gap the AI found gets the one action that can close it, picked from its wording.
  const gapAct = (g: string) => {
    if (!write) return null;
    if (/strategy note|instruction/i.test(g)) return <button type="button" className="secondary sm" onClick={() => setNoting(true)}>Write a note</button>;
    if (financial && /financial report|calculation (line|sheet)/i.test(g)) return <button type="button" className="secondary sm" onClick={() => setCalcing(true)}>Calculate the amount</button>;
    if (/\bno evidence|evidence (of|that)|extract/i.test(g)) return <button type="button" className="secondary sm" onClick={() => setFinding(true)}>Find evidence</button>;
    if (/in the materials|not (supplied|provided)|is supplied|are supplied|partial|full text|correspondence|notice|schedule|payment claim|invoice|letter/i.test(g)) return <Link className="btn secondary sm" to={`/cases/${caseId}/library/${firstLib}?import=1`}>Add documents</Link>;
    if (financial && /amount|figure|payment record|part-payment/i.test(g)) return <button type="button" className="secondary sm" onClick={() => setCalcing(true)}>Calculate the amount</button>;
    return null;
  };
  return (
    <div className="flow">
      <ErrorBox msg={err} />
      <p className="muted">Gather the material, then go through Summarise, Confirm and Draft. The AI uses only the material you confirm, cites every fact and flags what it cannot prove. You read and approve the result on the Claim tab.</p>
      <Materials c={c} caseId={caseId} firstLib={firstLib} caseEvidence={caseEvidence} write={write} onChange={onChange} finding={finding} setFinding={setFinding} calcing={calcing} setCalcing={setCalcing} noting={noting} setNoting={setNoting} />
      <section className={`card ${c.evidence.length ? "" : "disabled"}`}>
        <div className="row between stephead"><div className="h3">Step 1 · Summarise</div>{write && <button className={summarised || calcFirst ? "secondary" : undefined} disabled={!!busy || !c.evidence.length} title={c.evidence.length ? undefined : "Link at least one evidence item first"} onClick={() => { setJumpFrom(c.summary_run?.id ?? 0); go("summarise"); }}>{busy === "summarise" ? "Reading notes and evidence…" : s ? "Summarise again" : "Summarise with AI"}</button>}</div>
        <div className="small muted">Reads the strategy notes tagged to {c.ref} (and whole-dispute notes) and the evidence linked to it.</div>
        {busy === "summarise" && <Working text={`AI is reading ${plural(c.evidence.length, "evidence item")}${c.notes.length ? ` and ${plural(c.notes.length, "note")}` : ""}, usually under a minute.`} />}
        {busy !== "summarise" && calcFirst && write && c.evidence.length > 0 && <div className="row between gap wrap ai-find"><span className="small"><b>This is a money claim with no amount yet.</b> Calculate it from the financial ledger first, so the summary can cite the figure instead of flagging it as missing.</span>
          <button type="button" className="sm" onClick={() => setCalcing(true)}>Calculate the amount</button></div>}
        {busy !== "summarise" && s && !summarised && <div className="notice small mt"><Alert /> This summary was made without evidence, so it has nothing to cite. {c.evidence.length ? "Summarise again to use the evidence now linked." : "Link evidence above, then summarise again."}</div>}
        {busy !== "summarise" && summarised && <div className="ai-summary">
          <div className="small muted">Generated {fmtDateTime(c.summary_run.created_at)} using {label(c.summary_run.engine)}</div>
          <section><div className="h4">Proposed position</div><div className="prose"><CitedText text={s.proposed_position} evidence={c.evidence} reports={c.reports} /></div></section>
          <div className="grid2">
            <section><div className="h4">Supporting evidence</div><ul>{s.supporting.map((x: any, i: number) => <li key={i}><b>{x.ref}</b> {x.point}</li>)}</ul>{!s.supporting.length && <div className="muted small">None identified.</div>}</section>
            <section><div className="h4">Conflicting evidence</div><ul>{s.conflicting.map((x: any, i: number) => <li key={i}><b>{x.ref}</b> {x.point}</li>)}</ul>{!s.conflicting.length && <div className="muted small">None identified.</div>}</section>
          </div>
          <section><div className="h4">Possible counterarguments</div><ul className="prose">{s.counterarguments.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>{!s.counterarguments.length && <div className="muted small">None identified.</div>}</section>
          <section><div className="h4">Gaps <span className="muted small">· what the material does not prove yet</span></div>
            {s.gaps.length ? <ul className="gap-list">{s.gaps.map((x: string, i: number) => <li key={i}><Alert size={16} aria-hidden="true" /><span>{x}</span>{gapAct(x)}</li>)}</ul> : <div className="muted small">None identified.</div>}</section>
          <section><div className="h4">Proposed calculation or remedy</div>
          <div className="prose">{s.proposed_calculation.amount != null && <b>{money(s.proposed_calculation.amount)} </b>}{s.proposed_calculation.report_ref && <span className="small">({s.proposed_calculation.report_ref}: {s.proposed_calculation.result_key}) </span>}{s.proposed_calculation.explanation} {s.proposed_calculation.remedy}</div></section>
        </div>}
      </section>

      <section id="step-confirm" className={`card ${summarised && busy !== "summarise" ? "" : "disabled"}`} inert={busy === "summarise" ? true : undefined} aria-busy={busy === "summarise" || undefined}>
        <div className="h3">Step 2 · Confirm<Help>Check and adjust what the AI summarised: the position, the arguments, and which evidence, notes and report it may use. The draft in step 3 uses only what you confirm here.</Help></div>
        <div className="small muted">Edit the summary, choose the principal and any alternative argument, and approve the exact notes, evidence and report versions the draft may use.</div>
        {c.changes_since_confirm.length > 0 && <div className="notice small"><Alert /> Since your last confirmation: {c.changes_since_confirm.join(" ")}</div>}
        <label className="block">Confirmed summary<textarea disabled={!write} rows={4} value={conf.summary} onChange={(e) => type({ summary: e.target.value })} /></label>
        {write && ai && summarised && <div className="row between gap wrap ai-find"><span className="small">Not sure how to argue it? The AI can propose the main argument and fallbacks from the evidence. You edit them before confirming.</span>
          <button type="button" className="secondary sm" disabled={argsBusy} onClick={async () => { if ((conf.principal || conf.alternatives) && !(await confirm({ title: "Replace your arguments?", body: "The AI's suggestion replaces what is in Principal argument and Alternative arguments.", confirmLabel: "Replace" }))) return; suggestArgs(); }}>{argsBusy ? "Thinking…" : "Suggest arguments with AI"}</button></div>}
        <label className="block">Principal argument<span className="muted small"> · the main reason the claim should succeed</span><textarea disabled={!write} rows={2} placeholder="e.g. The amounts became due under clause 14 because no payment schedule was issued in time." value={conf.principal} onChange={(e) => type({ principal: e.target.value })} /></label>
        <div className="row gap wrap small">{c.notes.filter((n: any) => n.note_type === "argument").map((n: any) => <button key={n.id} type="button" className="link" onClick={() => type({ principal: n.body })}>Use note: {n.title}</button>)}</div>
        <label className="block">Alternative arguments<span className="muted small"> · optional, one per line: fallback reasons if the main one fails</span><textarea disabled={!write} rows={2} value={conf.alternatives} onChange={(e) => type({ alternatives: e.target.value })} /></label>
        <div className="grid3">
          <fieldset><legend>Strategy notes</legend>{c.notes.map((n: any) => <label key={n.id} className="chk"><input type="checkbox" disabled={!write} checked={conf.note_ids.includes(n.id)} onChange={() => toggle("note_ids", n.id)} /> {n.title} <span className="muted">v{n.version_no}</span></label>)}{!c.notes.length && <div className="muted small">No notes tagged to {c.ref}. Optional.</div>}</fieldset>
          <fieldset><legend>Evidence items</legend>{c.evidence.map((e: any) => <label key={e.id} className="chk" title={e.extract}><input type="checkbox" disabled={!write} checked={conf.evidence_ids.includes(e.id)} onChange={() => toggle("evidence_ids", e.id)} /> <b>{e.ref}</b> <span className="muted">{e.citation.replace(/^EV-\d+: /, "")}</span></label>)}{!c.evidence.length && <div className="muted small">No evidence linked to {c.ref} yet. Link evidence first (see the material box above).</div>}</fieldset>
          <fieldset><legend>Financial report versions</legend>{c.reports.map((r: any) => <label key={r.id} className="chk"><input type="checkbox" disabled={!write} checked={conf.report_ids.includes(r.id)} onChange={() => toggle("report_ids", r.id)} /> <span><span className="nowrap">{r.ref}</span> <span className="muted nowrap">{money(r.result)}</span>{r.newer_version_available && <span className="warn-text"> (newer: {r.latest_ref})</span>}</span></label>)}
            {!c.reports.length && <div className="muted small">No financial reports yet. Only needed for a money claim.</div>}
            {c.reports.length > 0 && <label className="block small">Amount from <select disabled={!write} value={conf.amount_report_id} onChange={(e) => setConf({ ...conf, amount_report_id: e.target.value })}><option value="">none</option>{c.reports.map((r: any) => <option key={r.id} value={r.id}>{r.ref}</option>)}</select>
              {rep && <select disabled={!write} value={conf.amount_result_key} onChange={(e) => setConf({ ...conf, amount_result_key: e.target.value })}>{rep.snapshot.calculation.map((l: any) => <option key={l.key} value={l.key}>{l.key}: {money(l.value)}</option>)}</select>}</label>}
          </fieldset>
        </div>
        {write && <button className={c.confirm_run ? "secondary mt" : "mt"} disabled={!summarised || !conf.evidence_ids.length || !!busy} title={!summarised ? "Summarise first" : !conf.evidence_ids.length ? "Tick at least one evidence item the draft may use" : undefined} onClick={() => go("confirm", { ...conf, alternatives: conf.alternatives.split("\n").map((x: string) => x.trim()).filter(Boolean), amount_report_id: conf.amount_report_id ? Number(conf.amount_report_id) : null })}>Confirm inputs</button>}
        {c.confirm_run && <span className="small muted"> Last confirmed {fmtDateTime(c.confirm_run.created_at)}: {c.confirm_run.output.evidence.length} evidence items, {c.confirm_run.output.notes.length} notes, {c.confirm_run.output.reports.length} reports.</span>}
      </section>

      <section className={`card ${c.confirm_run && busy !== "summarise" ? "" : "disabled"}`}>
        <div className="row between stephead"><div className="h3">Step 3 · Draft</div>{write && <button className={c.draft_run ? "secondary" : undefined} disabled={!c.confirm_run || !!busy} onClick={draft}>{busy === "draft" ? "Drafting…" : d ? "Redraft from confirmed inputs" : "Draft the four sections"}</button>}</div>
        <div className="small muted">Writes Claim Amount, Summary, Detail and Attached Evidence within the confirmed strategy and evidence only. Factual statements are cited; disputed statements are attributed; unsupported points are flagged as gaps.</div>
        {busy === "draft" && <Working text={`AI is drafting the four sections from ${plural(c.confirm_run?.output.evidence.length ?? 0, "evidence item")}, usually under a minute.`} />}
        {busy !== "draft" && d && <>
          <div className="small muted mt">Drafted {fmtDateTime(d.created_at)} using {label(d.engine)}. The four sections on the Claim tab were replaced with this draft.</div>
          {d.output.gaps.length > 0 && <div className="notice small"><b>Gaps flagged:</b><ul>{d.output.gaps.map((g: string, i: number) => <li key={i}>{g}</li>)}</ul></div>}
          <div className="row gap mt"><button className="secondary" onClick={goClaim}>Review, edit and approve on the Claim tab</button></div>
        </>}
      </section>
    </div>
  );
}
