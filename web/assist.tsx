// Optional AI helpers. Every one proposes; the person ticks what to keep, and nothing is saved without that click.
import React, { useContext, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, fmtDate, money } from "./api";
import { MeCtx, ErrorBox } from "./shared";
import { Modal, Button, Field, Textarea, useToast } from "./ui";
import { cat } from "./pages/financial";
import { ArrowUp, Sparkle, Copy, Check, Plus } from "./icons";

export const useAiOn = () => !!useContext(MeCtx)?.ai.enabled;

/** Loads AI proposals, shows them ticked, and saves the ones the person keeps. */
function AiPick<T>({ title, intro, load, item, save, addLabel, none, onClose, onDone }: {
  title: string; intro: string; load: () => Promise<T[]>; item: (x: T) => React.ReactNode; save: (keep: T[]) => Promise<string>;
  addLabel: (n: number) => string; none: string; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const [items, setItems] = useState<T[] | null>(null);
  const [pick, setPick] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { load().then((r) => { setItems(r); setPick(r.map((_, i) => i)); }).catch((x) => setErr(x.message)); }, []);
  const submit = async () => {
    setBusy(true); setErr("");
    try { toast(await save(pick.map((i) => items![i]))); onDone(); } catch (x: any) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal title={title} size="lg" busy={busy} onClose={onClose} onSubmit={submit}
      description={items?.length ? "Untick anything that is wrong or not useful, then keep the rest." : intro}
      footer={<><Button variant="secondary" type="button" onClick={onClose}>Cancel</Button>{!!items?.length && <Button type="submit" loading={busy} disabled={!pick.length}>{addLabel(pick.length)}</Button>}</>}>
      <ErrorBox msg={err} />
      {!items && !err && <div className="finding" role="status"><span className="spinner" aria-hidden="true" />The AI is reading. This takes a few seconds.</div>}
      {items && !items.length && <div className="empty small">{none}</div>}
      {!!items?.length && <fieldset className="pick-list"><legend>Suggestions</legend>
        {items.map((x, i) => (
          <label key={i} className="chk"><input type="checkbox" checked={pick.includes(i)} onChange={() => setPick(pick.includes(i) ? pick.filter((p) => p !== i) : [...pick, i])} />
            <span>{item(x)}</span></label>
        ))}
      </fieldset>}
    </Modal>
  );
}
const Item = ({ head, sub, body }: { head: React.ReactNode; sub?: React.ReactNode; body?: React.ReactNode }) => (
  <><span className="pick-quote"><b>{head}</b>{sub && <span className="muted small"> · {sub}</span>}</span>{body && <span className="pick-extract">{body}</span>}</>
);
const LIB: Record<string, string> = { correspondence: "Correspondence", contracts: "Contracts", legal: "Legal", reports: "Reports", financial: "Financial ledger" };

/* a. document details */
export function DocDetailsAi({ doc, onClose, onDone }: { doc: any; onClose: () => void; onDone: () => void }) {
  type F = { key: string; name: string; value: any; show: string };
  return <AiPick<F> title="Fill in the details with AI" intro="The AI reads the document and suggests its title, date, parties and library."
    none="The AI found nothing to change: the details already look right."
    load={async () => {
      const r = await api(`/documents/${doc.id}/ai-details`, { method: "POST" });
      const f: F[] = [
        { key: "title", name: "Title", value: r.title, show: r.title },
        { key: "doc_date", name: "Date", value: r.doc_date, show: fmtDate(r.doc_date) },
        { key: "parties", name: "Parties", value: r.parties, show: r.parties.join(", ") },
        { key: "library", name: "Library", value: r.library, show: LIB[r.library] },
      ];
      const cur: Record<string, any> = { title: doc.title, doc_date: doc.doc_date ?? "", parties: doc.parties, library: doc.library };
      return f.filter((x) => x.show && JSON.stringify(x.value) !== JSON.stringify(cur[x.key])).map((x) => ({ ...x, why: r.why } as any));
    }}
    item={(x: any) => <Item head={`${x.name}: ${x.show}`} body={x.key === "library" ? x.why : undefined} />}
    addLabel={(n) => `Use ${n} ${n === 1 ? "change" : "changes"}`}
    save={async (keep) => { await api(`/documents/${doc.id}`, { method: "PATCH", body: Object.fromEntries(keep.map((x) => [x.key, x.value])) }); return "Document details updated."; }}
    onClose={onClose} onDone={onDone} />;
}

/** A document still named after its file, or with no date, or (outside correspondence) no parties. Spreadsheets are rows, not documents: skipped. */
export const missingDetails = (d: any) => d.kind !== "csv" && /\.[a-z0-9]{2,4}$/i.test(d.title) || !d.doc_date || (d.library !== "correspondence" && !d.parties?.length);

/* a, for a whole library: the same suggestions for every document with missing details, ticked per field. */
// fresh: documents just imported, so every one is read and the library is checked too.
export function LibraryDetailsAi({ docs, onClose, onDone, fresh }: { docs: any[]; onClose: () => void; onDone: () => void; fresh?: boolean }) {
  type F = { doc: any; key: string; name: string; value: any; show: string };
  const todo = (fresh ? docs.filter((d) => d.kind !== "csv" && d.kind !== "image") : docs.filter(missingDetails)).slice(0, 10);
  return <AiPick<F> title={fresh ? "Check what the AI found" : "Fill in missing details with AI"}
    intro={fresh ? `The AI read ${todo.length === 1 ? "the new document" : `the ${todo.length} new documents`} and suggests where each belongs, its title, date and parties. Untick anything wrong, then keep the rest.`
      : `The AI reads ${todo.length === 1 ? "the document" : `the ${todo.length} documents`} with missing details and suggests a title, date and parties. Tick what to keep.`}
    none="The AI found nothing to add: the details already look right."
    load={async () => {
      const out = await Promise.all(todo.map(async (doc) => {
        const r = await api(`/documents/${doc.id}/ai-details`, { method: "POST" });
        const f: F[] = [
          { doc, key: "title", name: "Title", value: r.title, show: r.title },
          { doc, key: "doc_date", name: "Date", value: r.doc_date, show: fmtDate(r.doc_date) },
          { doc, key: "parties", name: "Parties", value: r.parties, show: r.parties.join(", ") },
          ...(fresh ? [{ doc, key: "library", name: "Belongs in", value: r.library, show: LIB[r.library] }] : []),
        ];
        const cur: Record<string, any> = { title: doc.title, doc_date: doc.doc_date ?? "", parties: doc.parties, library: doc.library };
        return f.filter((x) => x.show && JSON.stringify(x.value) !== JSON.stringify(cur[x.key]));
      }));
      return out.flat();
    }}
    item={(x) => <Item head={`${x.name}: ${x.show}`} sub={x.doc.title} />}
    addLabel={(n) => `Use ${n} ${n === 1 ? "change" : "changes"}`}
    save={async (keep) => {
      const byDoc = new Map<number, Record<string, any>>();
      for (const x of keep) byDoc.set(x.doc.id, { ...byDoc.get(x.doc.id), [x.key]: x.value });
      for (const [id, body] of byDoc) await api(`/documents/${id}`, { method: "PATCH", body });
      return `${byDoc.size} ${byDoc.size === 1 ? "document" : "documents"} updated.`;
    }}
    onClose={onClose} onDone={onDone} />;
}

/* b. strategy ideas */
const NOTE_TYPE: Record<string, string> = { argument: "Our argument", counterargument: "Their likely reply / our weak point", question: "To check" };
export function NotesAi({ caseId, onClose, onDone }: { caseId: number; onClose: () => void; onDone: () => void }) {
  return <AiPick<any> title="Strategy ideas from the AI" intro="The AI reads the documents and claims and suggests arguments, likely replies from the other side, and things to check."
    none="The AI has no new ideas beyond the notes you already have."
    load={async () => (await api(`/cases/${caseId}/ai-notes`, { method: "POST" })).notes}
    item={(n) => <Item head={n.title} sub={`${NOTE_TYPE[n.note_type]}${n.claim_refs.length ? ` · ${n.claim_refs.join(", ")}` : ""}`} body={n.body} />}
    addLabel={(n) => `Add ${n} ${n === 1 ? "note" : "notes"}`}
    save={async (keep) => {
      for (const n of keep) await api(`/cases/${caseId}/notes`, { body: { title: n.title, body: n.body, note_type: n.note_type, status: "working", claim_ids: n.claim_ids, whole_dispute: !n.claim_ids.length } });
      return `${keep.length} ${keep.length === 1 ? "note" : "notes"} added as working ideas.`;
    }}
    onClose={onClose} onDone={onDone} />;
}

/* c. ledger categories */
export function CategoriesAi({ doc, onClose, onDone }: { doc: any; onClose: () => void; onDone: () => void }) {
  return <AiPick<any> title="Sort the rows with AI" intro="The AI reads each row and suggests what type of amount it is (invoice, payment, delay cost…)."
    none="Every row already has a sensible type."
    load={async () => (await api(`/documents/${doc.id}/ai-categories`, { method: "POST" })).rows}
    item={(r) => <Item head={<>{r.reference || `Row ${r.id}`}: {cat(r.category) || "No type"} → {cat(r.suggested)}</>} sub={`${fmtDate(r.tx_date)} · ${money(r.amount)}`} body={r.description} />}
    addLabel={(n) => `Change ${n} ${n === 1 ? "row" : "rows"}`}
    save={async (keep) => {
      await api(`/documents/${doc.id}/categories`, { method: "PATCH", body: { changes: keep.map((r) => ({ id: r.id, category: r.suggested })) } });
      return `${keep.length} ${keep.length === 1 ? "row" : "rows"} updated. Re-run any financial scenario to use the new types.`;
    }}
    onClose={onClose} onDone={onDone} />;
}

/* d. chronology */
export function EventsAi({ caseId, onClose, onDone }: { caseId: number; onClose: () => void; onDone: () => void }) {
  return <AiPick<any> title="Build the chronology with AI" intro="The AI reads every document and lists the key events, each with the quote that shows it."
    none="The AI found no new dated events in the documents."
    load={async () => (await api(`/cases/${caseId}/ai-events`, { method: "POST" })).events}
    item={(e) => <Item head={`${fmtDate(e.date)} · ${e.title}`} sub={e.document} body={<>“{e.extract}”</>} />}
    addLabel={(n) => `Add ${n} ${n === 1 ? "event" : "events"}`}
    save={async (keep) => {
      await api(`/cases/${caseId}/events`, { body: { events: keep.map((e) => ({ date: e.date, title: e.title, document_id: e.document_id, page: e.page, quote: e.extract })) } });
      return `${keep.length} ${keep.length === 1 ? "event" : "events"} added to the chronology.`;
    }}
    onClose={onClose} onDone={onDone} />;
}

/* e. check before issuing */
export function PackCheck({ caseId, claims }: { caseId: number; claims: any[] }) {
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const go = async () => { setBusy(true); setErr(""); try { setRes(await api(`/cases/${caseId}/ai-pack-check`, { method: "POST" })); } catch (x: any) { setErr(x.message); } setBusy(false); };
  const link = (ref: string) => { const c = claims.find((x) => x.ref === ref); return c ? <Link key={ref} to={`/cases/${caseId}/claims/${c.id}`}>{ref}</Link> : ref; };
  return (
    <div className="aicheck">
      <div className="row between gap wrap">
        <span className="small muted">Optional: let the AI read the approved claims and point out mistakes before you issue. It only warns; it changes nothing.</span>
        <button className="secondary sm" disabled={busy} onClick={go}>{busy ? "Checking…" : res ? "Check again" : "Check with AI"}</button>
      </div>
      <ErrorBox msg={err} />
      {res && (res.findings.length ? <ul className="findings">
        {res.findings.map((f: any, i: number) => (
          <li key={i} className={f.level}><span className={`badge ${f.level === "problem" ? "stale" : "in_review"}`}>{f.level === "problem" ? "Fix" : "Check"}</span>
            <span>{f.claim_refs.length > 0 && <b>{f.claim_refs.map((r: string, j: number) => <React.Fragment key={r}>{j ? ", " : ""}{link(r)}</React.Fragment>)}: </b>}{f.message}</span></li>
        ))}
      </ul> : <div className="small okc mt">No problems found in {res.claims} approved {res.claims === 1 ? "claim" : "claims"}.</div>)}
    </div>
  );
}

/* f. questions about the case */
type Turn = { q: string; a?: string; sources?: any[]; err?: string };
const STARTERS = ["What is this case about?", "What does each side say about the amount?", "What are the key dates?"];

/** Ask about the case as a chat: each answer cites the passages it comes from. Kept until the page reloads. */
export function AskAi({ caseId, onClose }: { caseId: number; onClose: () => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState("");
  const busy = turns.length > 0 && !turns[turns.length - 1].a && !turns[turns.length - 1].err;
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [turns]);
  useEffect(() => { box.current?.focus(); }, [busy]);
  const [copied, setCopied] = useState(-1);
  const copy = async (i: number, t: Turn) => {
    const src = (t.sources || []).map((s: any, k: number) => `[${k + 1}] ${s.document}, page ${s.page}: "${s.extract}"`).join("\n");
    try { await navigator.clipboard.writeText(src ? `${t.a}\n\nSources:\n${src}` : t.a!); setCopied(i); setTimeout(() => setCopied(-1), 1500); } catch { /* clipboard refused: nothing to undo */ }
  };
  const send = async (question: string) => {
    const text = question.trim();
    if (!text || busy) return;
    // The last few answered turns go along so a follow-up question makes sense.
    const history = turns.filter((t) => t.a).slice(-4).map((t) => ({ q: t.q, a: t.a! }));
    setTurns((ts) => [...ts, { q: text }]); setQ("");
    try {
      const r = await api(`/cases/${caseId}/ask`, { body: { question: text, history } });
      setTurns((ts) => ts.map((t, i) => (i === ts.length - 1 ? { ...t, a: r.answer, sources: r.sources } : t)));
    } catch (x: any) { setTurns((ts) => ts.map((t, i) => (i === ts.length - 1 ? { ...t, err: x.message } : t))); }
  };
  return (
    <Modal size="lg" busy={busy} onClose={onClose}
      title={<span className="chat-title"><span className="chat-avatar" aria-hidden="true"><Sparkle size={14} /></span>Ask about this case
        {turns.length > 0 && <button type="button" className="ghost sm chat-new" disabled={busy} onClick={() => setTurns([])}><Plus size={14} />New chat</button>}</span>}
      description="Answers come only from the documents in this case, with the passage behind each fact."
      onSubmit={() => send(q)}
      footer={<><div className="chat-compose">
        <textarea ref={box} rows={1} maxLength={1000} aria-label="Your question" placeholder={turns.length ? "Ask a follow-up question" : "Ask anything about the documents in this case"} value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(q); } }} />
        <button type="submit" className="chat-send" disabled={busy || !q.trim()} aria-label="Send question"><ArrowUp size={16} /></button>
      </div><p className="chat-note">AI can be wrong. Check the sources before you rely on an answer.</p></>}>
      <div className="chat" aria-live="polite">
        {!turns.length && <div className="chat-empty">
          <div className="h3 nomb">What would you like to know?</div>
          <p>The AI reads the documents in this case and quotes where each fact comes from.</p>
          <div className="chat-starters">{STARTERS.map((s) => <button key={s} type="button" className="secondary sm" onClick={() => send(s)}>{s}</button>)}</div>
        </div>}
        {turns.map((t, i) => (
          <React.Fragment key={i}>
            <div className="msg me"><div className="bubble">{t.q}</div></div>
            <div className="msg ai">
              <span className="chat-avatar" aria-hidden="true"><Sparkle size={14} /></span>
              <div className="answer-body">
                {t.err ? <div className="chat-error" role="alert">{t.err} <button type="button" className="link" onClick={() => { setTurns((ts) => ts.filter((_, k) => k !== i)); send(t.q); }}>Try again</button></div>
                  : !t.a ? <span className="typing" role="status" aria-label="The AI is reading the documents"><i /><i /><i /><span>Reading the documents</span></span>
                  : <>
                    <p>{t.a}</p>
                    {!!t.sources?.length && <div className="chat-sources">
                      <div className="chat-sources-head">Sources</div>
                      <ol>{t.sources.map((s: any, k: number) => (
                        <li key={k}><span className="src-n">{k + 1}</span><div className="src-text"><q>{s.extract}</q>
                          <Link to={`/cases/${caseId}/documents/${s.document_id}`} onClick={onClose}>{s.document} · page {s.page}</Link></div></li>
                      ))}</ol>
                    </div>}
                    <div className="answer-actions"><button type="button" className="ghost sm" onClick={() => copy(i, t)}>{copied === i ? <><Check size={14} />Copied</> : <><Copy size={14} />Copy</>}</button></div>
                  </>}
              </div>
            </div>
          </React.Fragment>
        ))}
        <div ref={end} />
      </div>
    </Modal>
  );
}


/* g. executive summary at the front of the pack */
export function ExecSummary({ kase, ai, write, onSaved }: { kase: any; ai: boolean; write: boolean; onSaved: () => void }) {
  const toast = useToast();
  const [text, setText] = useState<string>(kase.exec_summary ?? "");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const dirty = text.trim() !== (kase.exec_summary ?? "").trim();
  const draft = async () => {
    setBusy("ai"); setErr("");
    try { setText((await api(`/cases/${kase.id}/ai-exec-summary`, { method: "POST" })).text); } catch (x: any) { setErr(x.message); }
    setBusy("");
  };
  const save = async () => {
    setBusy("save"); setErr("");
    try { await api(`/cases/${kase.id}`, { method: "PATCH", body: { exec_summary: text } }); toast(text.trim() ? "Executive summary saved for the next pack." : "Cleared: the pack will use the case description."); onSaved(); }
    catch (x: any) { setErr(x.message); }
    setBusy("");
  };
  return (
    <div className="card mt">
      <div className="row between gap wrap"><div className="h3 nomb">Executive summary <span className="muted small">optional</span></div>
        {ai && <button className="secondary sm" disabled={!!busy} onClick={draft}>{busy === "ai" ? "Writing…" : text ? "Write a new draft with AI" : "Draft with AI"}</button>}</div>
      <p className="small muted nomt">The first page of the pack after the cover. Leave it empty to use the case description. Read and edit any AI draft before you save; it cites evidence as [EV-001].</p>
      <ErrorBox msg={err} />
      <Textarea aria-label="Executive summary" rows={8} disabled={!write} value={text} placeholder={kase.description || "What the dispute is about, what is claimed and the outcome sought."} onChange={(e) => setText(e.target.value)} />
      {write && <div className="row gap mt"><Button variant="secondary" loading={busy === "save"} disabled={!dirty || !!busy} onClick={save}>Save for the pack</Button>{dirty && <span className="small muted">Not saved yet</span>}</div>}
    </div>
  );
}
