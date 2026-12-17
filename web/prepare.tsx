// "Prepare the case with AI": runs the claim steps in order across the whole case.
// Nothing is kept without a tick: the person picks the claims and the evidence. It stops at Confirm (the brief):
// the AI summarises each claim, and the person confirms the material and writes the draft on the claim.
import React, { useState } from "react";
import { api, label } from "./api";
import { ErrorBox } from "./shared";
import { Modal, Button, useToast } from "./ui";

type Stage = "intro" | "claims" | "evidence" | "summary" | "done";
const STEPS: [Stage, string][] = [["claims", "Claims"], ["evidence", "Evidence"], ["summary", "Summaries"]];

export function PrepareCase({ caseId, onClose, onDone }: { caseId: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [stage, setStage] = useState<Stage>("intro");
  const [claims, setClaims] = useState<any[]>([]);
  const [found, setFound] = useState<any[] | null>(null);   // claim suggestions, or evidence results
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const loadClaims = async () => { const c = await api(`/cases/${caseId}/claims`); setClaims(c); return c as any[]; };
  const toggle = (k: string) => { const n = new Set(pick); n.has(k) ? n.delete(k) : n.add(k); setPick(n); };
  const fail = (x: any) => { setErr(x.message); setBusy(false); setProgress(""); };

  // Step 1: claims. Skipped when the case already has some.
  const startClaims = async () => {
    setErr(""); setBusy(true);
    try {
      const c = await loadClaims();
      if (c.length) return startEvidence(c);
      setStage("claims"); setProgress("Reading the documents for possible claims…");
      const r = await api(`/cases/${caseId}/suggest-claims`, { method: "POST" });
      setFound(r.claims); setPick(new Set(r.claims.map((_: any, i: number) => String(i)))); setProgress(""); setBusy(false);
    } catch (x) { fail(x); }
  };
  const saveClaims = async () => {
    setBusy(true);
    try {
      for (const [i, s] of (found || []).entries()) if (pick.has(String(i))) await api(`/cases/${caseId}/claims`, { body: { title: s.title, remedy_type: s.remedy_type } });
      onDone();
      await startEvidence(await loadClaims());
    } catch (x) { fail(x); }
  };

  // Step 2: evidence for each open claim that has none.
  const startEvidence = async (all: any[]) => {
    setStage("evidence"); setFound(null); setPick(new Set()); setBusy(true);
    const need = all.filter((c) => c.status !== "approved" && !c.links);
    if (!need.length) return startSummaries(all);
    try {
      const out: any[] = [];
      for (const [i, c] of need.entries()) {
        setProgress(`Looking for evidence for ${c.ref} (${i + 1} of ${need.length})…`);
        const r = await api(`/claims/${c.id}/find-evidence`, { method: "POST" });
        for (const d of r.results) for (const p of d.passages) out.push({ claim: c, doc: d.document, p });
      }
      setFound(out); setPick(new Set(out.map((_, i) => String(i)))); setProgress(""); setBusy(false);
    } catch (x) { fail(x); }
  };
  const saveEvidence = async () => {
    setBusy(true);
    try {
      for (const [i, x] of (found || []).entries()) {
        if (!pick.has(String(i))) continue;
        await api(`/cases/${caseId}/evidence`, { body: { document_id: x.doc.id, page: x.p.page, start: x.p.start, end: x.p.end, extract: x.p.extract, explanation: x.p.why, links: [{ claim_id: x.claim.id, point: x.p.why, relation: x.p.relation }] } });
      }
      onDone();
      await startSummaries(await loadClaims());
    } catch (x) { fail(x); }
  };

  // Step 3: AI summaries for open claims that have evidence and no text yet. Confirm and Draft stay with the person.
  const startSummaries = async (all: any[]) => {
    const ready = all.filter((c) => c.status !== "approved" && c.links && !c.summary && !c.detail && !c.summarised);
    setStage(ready.length ? "summary" : "done"); setFound(ready); setPick(new Set(ready.map((c) => String(c.id)))); setBusy(false); setProgress("");
  };
  const summariseClaims = async () => {
    setBusy(true);
    let n = 0;
    try {
      for (const c of (found || []).filter((x) => pick.has(String(x.id)))) {
        setProgress(`Summarising ${c.ref} (${n + 1} of ${pick.size})…`);
        await api(`/claims/${c.id}/summarise`, { method: "POST" });
        n++;
      }
      toast(`${n} ${n === 1 ? "claim" : "claims"} summarised. Confirm the material on each claim.`);
      onDone(); setStage("done"); setBusy(false); setProgress("");
    } catch (x) { fail(x); onDone(); }
  };

  const n = pick.size;
  const footer = {
    intro: <Button onClick={startClaims} loading={busy}>Start</Button>,
    claims: found && <Button onClick={saveClaims} loading={busy} disabled={!n && !!found.length}>{found.length ? `Add ${n} ${n === 1 ? "claim" : "claims"} and continue` : "Continue"}</Button>,
    evidence: found && <Button onClick={saveEvidence} loading={busy}>{n ? `Save ${n} as evidence and continue` : "Continue"}</Button>,
    summary: <Button onClick={summariseClaims} loading={busy} disabled={!n}>Summarise {n} {n === 1 ? "claim" : "claims"}</Button>,
    done: <Button onClick={onClose}>Done</Button>,
  }[stage];
  return (
    <Modal size="lg" title="Prepare the case with AI" busy={busy} onClose={onClose}
      description={stage === "intro" ? undefined : <ol className="prep-steps">{STEPS.map(([k, t], i) => <li key={k} className={k === stage ? "on" : STEPS.findIndex(([s]) => s === stage) > i || stage === "done" ? "done" : ""}>{i + 1}. {t}</li>)}</ol>}
      footer={<>{stage !== "done" && <Button variant="secondary" type="button" onClick={onClose}>Stop here</Button>}{footer}</>}>
      <ErrorBox msg={err} />
      {stage === "intro" && <div className="stack">
        <p>The AI goes through the case in three steps. You decide at each one:</p>
        <ol className="howto-steps">
          <li><span><b>Claims.</b> It suggests what you could claim from the documents; you tick the ones to add. Skipped if you already have claims.</span></li>
          <li><span><b>Evidence.</b> For each claim without evidence, it points out the passages that prove it; you tick the ones to keep.</span></li>
          <li><span><b>Summaries.</b> It summarises each claim: the position, the evidence for and against, and the gaps. It stops there: on each claim you confirm what the draft may use, then write and approve it.</span></li>
        </ol>
        <p className="muted small">You can stop after any step. Amounts are worked out separately, from the ledger, on each claim.</p>
      </div>}
      {progress && <div className="finding" role="status"><span className="spinner" aria-hidden="true" />{progress}</div>}
      {stage === "claims" && found && (found.length ? <fieldset className="pick-list"><legend>Claims you could make</legend>
        {found.map((s, i) => <label key={i} className="chk"><input type="checkbox" checked={pick.has(String(i))} onChange={() => toggle(String(i))} />
          <span><span className="pick-quote"><b>{s.title}</b> <span className="muted small">· {label(s.remedy_type)}</span></span><span className="pick-extract">{s.why}</span></span></label>)}
      </fieldset> : <div className="empty small">The documents do not point to a claim. Add one yourself on the Claims page.</div>)}
      {stage === "evidence" && found && (found.length ? <fieldset className="pick-list"><legend>Passages found</legend>
        {found.map((x, i) => <label key={i} className="chk"><input type="checkbox" checked={pick.has(String(i))} onChange={() => toggle(String(i))} />
          <span><span className="pick-quote"><b>{x.claim.ref}</b> · "{x.p.extract.length > 260 ? x.p.extract.slice(0, 260) + "…" : x.p.extract}"</span>
            <span className="pick-extract">{x.p.why} <span className={`rel ${x.p.relation}`}>{label(x.p.relation)}</span> · {x.doc.title}, page {x.p.page}</span></span></label>)}
      </fieldset> : <div className="empty small">No new passages found. You can still mark evidence yourself in each document.</div>)}
      {stage === "summary" && found && <fieldset className="pick-list"><legend>Claims to summarise</legend>
        {found.map((c) => <label key={c.id} className="chk"><input type="checkbox" checked={pick.has(String(c.id))} onChange={() => toggle(String(c.id))} />
          <span><span className="pick-quote"><b>{c.ref}</b> {c.title}</span><span className="pick-extract">{c.links} evidence {c.links === 1 ? "link" : "links"}</span></span></label>)}
      </fieldset>}
      {stage === "done" && <div className="empty small">Done. Open each claim to confirm what the draft may use (step 2), then write the draft, add an amount if it needs one, and approve it. The <b>To check</b> list on the overview shows what is left.</div>}
    </Modal>
  );
}
