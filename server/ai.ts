import { readI } from "../shared/readI.ts";
import "./env.ts";
import { HttpError } from "./errors.ts";
import { GUARD, fence, attr } from "./guard.ts";
import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { all, get, J } from "./db.ts";

export const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const hash = (o: any) => crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 16);

export function aiEnabled() {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) && process.env.AI_OFFLINE !== "1";
}
/** AI is set up on this server and not switched off for this case. */
export const aiOn = (caseId: number) => aiEnabled() && !get("SELECT ai_off FROM cases WHERE id=?", caseId)?.ai_off;

/* ------------------------------------------------------------------ inputs */

export function evidenceView(evId: number, forClaim?: number) {
  const e = get("SELECT * FROM evidence WHERE id=? AND deleted_at IS NULL", evId);
  if (!e) return null;
  const loc = J(e.location, {});
  let source: any = null;
  if (e.document_id) {
    const d = get("SELECT id, title, library, also_library, version_label, version_no, version_group, doc_date, sender, recipients, kind FROM documents WHERE id=?", e.document_id);
    const latest = get("SELECT MAX(version_no) m FROM documents WHERE version_group=?", d.version_group)?.m;
    source = { type: "document", ...d, newer_version_available: latest > d.version_no };
  }
  if (e.report_id) {
    const r = get("SELECT r.id, r.ref, r.version_no, r.scenario_id, r.result, r.created_at, s.name scenario FROM reports r JOIN scenarios s ON s.id=r.scenario_id WHERE r.id=?", e.report_id);
    const latest = get("SELECT MAX(version_no) m FROM reports WHERE scenario_id=?", r.scenario_id)?.m;
    source = { type: "report", ...r, newer_version_available: latest > r.version_no };
  }
  const all_links = all("SELECT l.id, l.claim_id, c.ref claim_ref, c.title claim_title, l.point, l.relation, c.deleted_at FROM evidence_links l JOIN claims c ON c.id=l.claim_id WHERE l.evidence_id=? ORDER BY c.sort_order, c.id", evId);
  // OCR text a person corrected: shown, printed and sent to the AI instead of what the machine read, which stays stored.
  const fix = e.extract_fix, ocr_original = fix == null ? null : loc.region ? loc.ocr ?? "" : e.extract;
  const print = (links: any[]) => hash({ extract: e.extract, location: loc, explanation: e.explanation, document_id: e.document_id, report_id: e.report_id, links, ...(fix == null ? {} : { fix }) });
  // The fingerprint counts links to claims in the Trash too, so deleting a draft claim does not make other approvals look stale.
  const fingerprint = print(all_links.map((l) => [l.claim_id, l.point, l.relation]));
  // What one claim relies on: this item and its own links, so using the item for another claim changes nothing here.
  const fingerprint_for = forClaim ? print(all_links.filter((l) => l.claim_id === forClaim).map((l) => [l.point, l.relation])) : undefined;
  const links = all_links.filter((l) => !l.deleted_at).map(({ deleted_at, ...l }) => l);
  // Shown and printed with "I" where OCR read "|"; the stored extract (and the fingerprint above) stay as saved.
  return { ...e, extract: fix != null && !loc.region ? fix : readI(e.extract), location: fix != null && loc.region ? { ...loc, ocr: fix } : loc, ocr_original, from_ocr: fromOcr(e, loc),
    source, links, citation: citationText(e.ref, source, loc), fingerprint, fingerprint_for };
}

/** The words of this item were read from an image by OCR, so they may need correcting. */
function fromOcr(e: any, loc: any): boolean {
  if (loc.region) return !!loc.ocr;
  if (e.kind !== "passage" || !e.document_id) return false;
  return !!get("SELECT 1 FROM documents d, json_each(d.pages) p WHERE d.id=? AND json_extract(p.value, '$.n')=? AND json_extract(p.value, '$.meta.ocr')='done'", e.document_id, loc.page ?? 0);
}

export function citationText(ref: string, source: any, loc: any) {
  if (!source) return ref;
  if (source.type === "report") return `${ref}: Financial report ${source.ref} (${source.scenario})${loc.label ? `, ${loc.label}` : ""}`;
  const parts = [`${source.title} (${source.version_label})`];
  if (source.kind === "email") parts.push(`${(source.sender ?? "").replace(/\s*<[^>]+>/g, "")}${source.doc_date ? `, ${source.doc_date}` : ""}`);
  if (loc.clause) parts.push(`cl. ${loc.clause}`);
  if (loc.page && source.kind === "pdf") parts.push(`p. ${loc.page}`);
  if (loc.row) parts.push(`row ${loc.row}`);
  if (loc.region) parts.push(source.kind === "pdf" ? "image area" : loc.label);
  if (source.kind === "email" && loc.page_label) parts.push(loc.page_label.toLowerCase());
  return `${ref}: ${parts.filter(Boolean).join(", ")}`;
}

export function noteView(nid: number, forClaim?: number) {
  const n = get("SELECT * FROM notes WHERE id=? AND deleted_at IS NULL", nid);
  if (!n) return null;
  const claims = all("SELECT c.id, c.ref, c.title, c.deleted_at FROM note_claims nc JOIN claims c ON c.id=nc.claim_id WHERE nc.note_id=?", nid);
  const evidence = all("SELECT e.id, e.ref, e.deleted_at FROM note_evidence ne JOIN evidence e ON e.id=ne.evidence_id WHERE ne.note_id=?", nid);
  const print = (c: number[]) => hash({ t: n.title, b: n.body, s: n.status, ty: n.note_type, c, e: evidence.map((e) => e.id) });
  // As for evidence: tags to items in the Trash count for the fingerprint but are not shown.
  const live = (xs: any[]) => xs.filter((x) => !x.deleted_at).map(({ deleted_at, ...x }) => x);
  return { ...n, claims: live(claims), evidence: live(evidence), fingerprint: print(claims.map((c) => c.id)),
    fingerprint_for: forClaim ? print(claims.filter((c) => c.id === forClaim).map((c) => c.id)) : undefined };
}

export function reportView(rid: number) {
  const r = get("SELECT r.*, s.name scenario FROM reports r JOIN scenarios s ON s.id=r.scenario_id WHERE r.id=?", rid);
  if (!r) return null;
  const latest = get("SELECT id, ref, version_no FROM reports WHERE scenario_id=? ORDER BY version_no DESC LIMIT 1", r.scenario_id);
  return { ...r, snapshot: J(r.snapshot), latest_id: latest.id, latest_ref: latest.ref, newer_version_available: latest.version_no > r.version_no };
}

/** Everything tagged to a claim: notes (claim + whole-dispute, not set aside), linked evidence, reports used. */
export function gatherClaimInputs(claimId: number) {
  const claim = get("SELECT * FROM claims WHERE id=?", claimId);
  const noteIds = all(
    `SELECT id FROM notes WHERE case_id=? AND deleted_at IS NULL AND status!='set_aside' AND (whole_dispute=1 OR id IN (SELECT note_id FROM note_claims WHERE claim_id=?)) ORDER BY id`,
    claim.case_id, claimId).map((r) => r.id);
  const notes = noteIds.map((id) => noteView(id, claimId));
  const evIds = new Set<number>(all("SELECT DISTINCT evidence_id FROM evidence_links WHERE claim_id=?", claimId).map((r) => r.evidence_id));
  for (const n of notes) for (const e of n!.evidence) evIds.add(e.id);
  const evidence = [...evIds].sort((a, b) => a - b).map((id) => evidenceView(id, claimId)).filter(Boolean);
  const repIds = new Set<number>(evidence.filter((e) => e!.report_id).map((e) => e!.report_id));
  if (claim.amount_report_id) repIds.add(claim.amount_report_id);
  const reports = [...repIds].map(reportView);
  return { claim, notes, evidence, reports };
}

/* ------------------------------------------------------------------ prompts */

const SYSTEM = `You assist a dispute resolution team preparing claims for a formal dispute pack.
Work only from the materials supplied in the user message: strategy notes, evidence items (each with a reference such as EV-003) and financial report versions (references such as FR-2 v1).
Rules:
- Every factual assertion must cite the evidence reference(s) it relies on in square brackets, e.g. [EV-003]. Cite financial figures to the report reference and line, e.g. [FR-2 v1: result].
- Never invent facts, dates, amounts, clause numbers or references that are not in the materials.
- Where a statement is disputed or is one party's account, attribute it to that party ("The Principal's engineer stated ...").
- Where the approved materials do not support a point that the argument needs, do not fill the gap: flag it as a gap.
- Write in plain, formal English suitable for a claim submission. No markdown headings; short paragraphs are fine.
${GUARD}`;

function materialsBlock(inp: ReturnType<typeof gatherClaimInputs>, opts?: { confirmedSummary?: string; principal?: string; alternatives?: string[] }) {
  const c = inp.claim;
  const lines: string[] = [];
  lines.push(`<claim ref="${c.ref}" title="${attr(c.title)}" remedy_type="${c.remedy_type}"${c.remedy_text ? ` remedy="${attr(c.remedy_text)}"` : ""} relation="${c.relation_type}"/>`);
  if (opts?.confirmedSummary) lines.push(`<confirmed_summary>\n${fence(opts.confirmedSummary)}\n</confirmed_summary>`);
  if (opts?.principal) lines.push(`<principal_argument>\n${fence(opts.principal)}\n</principal_argument>`);
  if (opts?.alternatives?.length) lines.push(`<alternative_arguments>\n${opts.alternatives.map((a) => `- ${fence(a)}`).join("\n")}\n</alternative_arguments>`);
  lines.push("<strategy_notes>");
  for (const n of inp.notes) lines.push(`<note id="N-${n!.id}" type="${n!.note_type}" status="${n!.status}" scope="${n!.whole_dispute ? "whole dispute" : n!.claims.map((x: any) => x.ref).join(",")}" linked_evidence="${n!.evidence.map((e: any) => e.ref).join(",")}">\n${fence(n!.title)}\n${fence(n!.body)}\n</note>`);
  lines.push("</strategy_notes>\n<evidence>");
  for (const e of inp.evidence) {
    const link = e!.links.filter((l: any) => l.claim_id === c.id).map((l: any) => `${l.relation}: ${l.point}`).join(" | ");
    lines.push(`<item ref="${e!.ref}" source="${attr(e!.citation)}" relation_to_this_claim="${attr(link) || "linked via note"}">\n<extract>${fence(e!.extract)}</extract>${e!.explanation ? `\n<what_it_shows>${fence(e!.explanation)}</what_it_shows>` : ""}\n</item>`);
  }
  lines.push("</evidence>\n<financial_reports>");
  for (const r of inp.reports) {
    const s = r!.snapshot;
    lines.push(`<report ref="${r!.ref}" scenario="${attr(s.scenario.name)}" period="${s.period.from} to ${s.period.to}">\nAssumptions: ${fence((s.assumptions || []).join("; ")) || "none"}\n${fence(s.calculation.map((l: any) => `line ${l.key}: ${l.label} = ${l.value.toFixed(2)} (${l.formula}${l.basis ? `; basis: ${l.basis}` : ""})`).join("\n"))}\n</report>`);
  }
  lines.push("</financial_reports>");
  return lines.join("\n");
}

const pointSchema = { type: "object", additionalProperties: false, required: ["ref", "point"], properties: { ref: { type: "string" }, point: { type: "string" } } };
const SUMMARY_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["proposed_position", "supporting", "conflicting", "counterarguments", "gaps", "proposed_calculation"],
  properties: {
    proposed_position: { type: "string" },
    supporting: { type: "array", items: pointSchema },
    conflicting: { type: "array", items: pointSchema },
    counterarguments: { type: "array", items: { type: "string" } },
    gaps: { type: "array", items: { type: "string" } },
    proposed_calculation: {
      type: "object", additionalProperties: false, required: ["amount", "report_ref", "result_key", "explanation", "remedy"],
      properties: { amount: { anyOf: [{ type: "number" }, { type: "null" }] }, report_ref: { anyOf: [{ type: "string" }, { type: "null" }] }, result_key: { anyOf: [{ type: "string" }, { type: "null" }] }, explanation: { type: "string" }, remedy: { type: "string" } },
    },
  },
};
const DRAFT_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["amount", "amount_basis", "remedy_text", "summary", "detail", "attached_evidence", "gaps"],
  properties: {
    amount: { anyOf: [{ type: "number" }, { type: "null" }] },
    amount_basis: { type: "string" },
    remedy_text: { type: "string" },
    summary: { type: "string" },
    detail: { type: "string" },
    attached_evidence: { type: "array", items: { type: "object", additionalProperties: false, required: ["ref", "point", "relation"], properties: { ref: { type: "string" }, point: { type: "string" }, relation: { type: "string", enum: ["supports", "contradicts", "context"] } } } },
    gaps: { type: "array", items: { type: "string" } },
  },
};

/** Every call names the case it is for, so a case with AI switched off can never be sent, whichever route asks. */
export async function callClaude(caseId: number, instruction: string, materials: string, schema: any, system = SYSTEM, effort: "low" | "high" = "high") {
  if (!aiOn(caseId)) throw new HttpError(409, "AI is switched off for this case.");
  const client = new Anthropic();
  const resp = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort, format: { type: "json_schema", schema } },
    system,
    messages: [{ role: "user", content: `${materials}\n\n${instruction}` }],
  } as any);
  if (resp.stop_reason === "refusal") throw new HttpError(502, "The model declined this request.");
  if (resp.stop_reason === "max_tokens") throw new HttpError(502, "The model response was cut off. Try again, or shorten the inputs.");
  const text = resp.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return JSON.parse(text);
}

/* ------------------------------------------------------------------ steps */

export async function summarise(claimId: number) {
  const inp = gatherClaimInputs(claimId);
  const materials = materialsBlock(inp);
  const instruction = `Prepare a review summary for claim ${inp.claim.ref} for the author to check before drafting.
Give: the proposed position (2-4 sentences, citing evidence); the evidence supporting it and the evidence that conflicts with it (each with the specific point it goes to); possible counterarguments the other party may raise; gaps in the materials; and the proposed calculation or remedy, naming the report reference and calculation line key that the amount should come from (null if non-financial).`;
  const ai = aiOn(inp.claim.case_id);
  const output = ai ? await callClaude(inp.claim.case_id, instruction, materials, SUMMARY_SCHEMA) : offlineSummary(inp);
  return { inputs: snapshotInputs(inp), output, engine: ai ? MODEL : "offline-template" };
}

export async function draft(claimId: number, confirm: any) {
  const full = gatherClaimInputs(claimId);
  // restrict to the approved materials only
  const inp = {
    claim: full.claim,
    notes: full.notes.filter((n) => confirm.note_ids.includes(n!.id)),
    evidence: full.evidence.filter((e) => confirm.evidence_ids.includes(e!.id)),
    reports: full.reports.filter((r) => confirm.report_ids.includes(r!.id)),
  };
  const materials = materialsBlock(inp, { confirmedSummary: confirm.summary, principal: confirm.principal, alternatives: confirm.alternatives });
  const instruction = `Draft claim ${inp.claim.ref} within the confirmed summary, principal argument and approved materials only.
Return:
- amount: the amount sought (number) taken from an approved report line, or null for a non-financial claim;
- amount_basis: one or two sentences explaining how the amount was calculated, citing the report reference and line;
- remedy_text: the outcome sought (financial and/or non-financial);
- summary: a short statement of what happened, the basis of the claim and the outcome sought (one paragraph, cited);
- detail: the facts, chronology, contractual/legal basis and reasoning connecting the evidence to the amount or remedy. Cite every factual assertion. Present the principal argument first; present any alternative argument after it, expressly in the alternative. Attribute disputed statements to the party that made them. Where a needed point is not supported, write [GAP: ...] inline;
- attached_evidence: each approved evidence item relied on, with the point it supports and its relation;
- gaps: every gap you flagged.`;
  const ai = aiOn(inp.claim.case_id);
  const output = ai ? await callClaude(inp.claim.case_id, instruction, materials, DRAFT_SCHEMA) : offlineDraft(inp, confirm);
  // citation check: any cited ref that was not approved is flagged as a gap
  const allowed = new Set([...inp.evidence.map((e) => e!.ref), ...inp.reports.map((r) => r!.ref)]);
  const cited = new Set<string>();
  for (const m of `${output.summary}\n${output.detail}\n${output.amount_basis}`.matchAll(/\[([^\]]+)\]/g))
    for (const part of m[1].split(/[;,]/)) {
      const ref = part.trim().split(":")[0].trim();
      if (/^(EV-\d+|FR-\d+ v\d+)$/.test(ref)) cited.add(ref);
    }
  const unapproved = [...cited].filter((r) => !allowed.has(r));
  if (unapproved.length) output.gaps.push(`Draft cites materials that were not approved for drafting: ${unapproved.join(", ")}. Remove or approve them.`);
  return { inputs: snapshotInputs(inp), output, engine: ai ? MODEL : "offline-template" };
}

export function snapshotInputs(inp: ReturnType<typeof gatherClaimInputs>) {
  // claim_id says the fingerprints below are this claim's own (fingerprint_for). Older snapshots have none and count every link.
  return {
    claim_id: inp.claim.id as number,
    notes: inp.notes.map((n) => ({ id: n!.id, title: n!.title, version_no: n!.version_no, status: n!.status, fingerprint: n!.fingerprint_for })),
    evidence: inp.evidence.map((e) => ({ id: e!.id, ref: e!.ref, fingerprint: e!.fingerprint_for, document_id: e!.document_id, document_version: e!.source?.version_label ?? null, report_id: e!.report_id })),
    reports: inp.reports.map((r) => ({ id: r!.id, ref: r!.ref, result: r!.result })),
  };
}

/** Compare the inputs a claim version was approved with against the current state of those sources. */
export function sourceChanges(inputs: any) {
  const changes: string[] = [];
  const now = (x: { fingerprint: string; fingerprint_for?: string }) => (inputs.claim_id ? x.fingerprint_for : x.fingerprint);
  for (const n of inputs.notes || []) {
    const cur = noteView(n.id, inputs.claim_id);
    if (!cur) changes.push(`Strategy note "${n.title}" has been deleted.`);
    else if (now(cur) !== n.fingerprint) changes.push(`Strategy note "${cur.title}" changed (now v${cur.version_no}, status ${cur.status}).`);
  }
  for (const e of inputs.evidence || []) {
    const cur = evidenceView(e.id, inputs.claim_id);
    if (!cur) changes.push(`Evidence ${e.ref} has been deleted.`);
    else {
      if (now(cur) !== e.fingerprint) changes.push(`Evidence ${e.ref} was edited (extract, explanation or claim links).`);
      if (cur.source?.type === "document" && cur.source.newer_version_available) changes.push(`The source of ${e.ref} ("${cur.source.title}") has a newer version.`);
    }
  }
  for (const r of inputs.reports || []) {
    const cur = reportView(r.id);
    if (cur?.newer_version_available) changes.push(`Financial report ${r.ref} has been re-run: ${cur.latest_ref} is available. The claim still cites ${r.ref}.`);
  }
  return changes;
}

/* ------------------------------------------------------------------ offline fallback (no API key) */

function offlineSummary(inp: ReturnType<typeof gatherClaimInputs>) {
  const c = inp.claim;
  const mine = (e: any) => e.links.filter((l: any) => l.claim_id === c.id);
  const supporting = inp.evidence.flatMap((e) => mine(e).filter((l: any) => l.relation !== "contradicts").map((l: any) => ({ ref: e!.ref, point: `${l.point} (${l.relation})` })));
  const conflicting = inp.evidence.flatMap((e) => mine(e).filter((l: any) => l.relation === "contradicts").map((l: any) => ({ ref: e!.ref, point: l.point })));
  const rep = inp.reports.find((r) => r!.id === c.amount_report_id) || inp.reports[inp.reports.length - 1];
  const args = inp.notes.filter((n) => n!.note_type === "argument");
  return {
    proposed_position: `${args.map((n) => n!.body.split("\n")[0]).join(" ")} ${supporting.length ? `Supported by ${[...new Set(supporting.map((s) => s.ref))].map((r) => `[${r}]`).join(", ")}.` : ""}`.trim(),
    supporting,
    conflicting,
    counterarguments: inp.notes.filter((n) => n!.note_type === "counterargument").map((n) => `${n!.title}: ${n!.body}`),
    gaps: [
      ...inp.notes.filter((n) => n!.note_type === "question").map((n) => `${n!.title}: ${n!.body}`),
      ...(c.remedy_type !== "non_financial" && !rep ? ["No financial report is linked to support an amount."] : []),
    ],
    proposed_calculation: rep
      ? { amount: rep.snapshot.result, report_ref: rep.ref, result_key: "result", explanation: `${rep.snapshot.scenario.name}: ${rep.snapshot.calculation.filter((l: any) => l.kind !== "result").map((l: any) => `${l.label} ${l.value.toFixed(2)}`).join("; ")}.`, remedy: c.remedy_text || "Payment of the amount claimed." }
      : { amount: null, report_ref: null, result_key: null, explanation: "No financial calculation.", remedy: c.remedy_text || "" },
  };
}

function offlineDraft(inp: ReturnType<typeof gatherClaimInputs>, confirm: any) {
  const c = inp.claim;
  const money = (n: number) => `$${n.toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const rep = inp.reports.find((r) => r!.id === (confirm.amount_report_id ?? c.amount_report_id)) || inp.reports[0];
  const key = confirm.amount_result_key || c.amount_result_key || "result";
  const line = rep?.snapshot.calculation.find((l: any) => l.key === key);
  const att = inp.evidence.map((e) => {
    const l = e!.links.find((x: any) => x.claim_id === c.id);
    return { ref: e!.ref, point: l?.point || e!.explanation || "Context", relation: (l?.relation || "context") as string };
  });
  const facts = inp.evidence.map((e) => `${e!.explanation || e!.extract.slice(0, 200)} [${e!.ref}]`);
  const alt = (confirm.alternatives || []).map((a: string) => `In the alternative, ${a.charAt(0).toLowerCase()}${a.slice(1)}`);
  return {
    amount: line ? line.value : null,
    amount_basis: line ? `${line.label} under ${rep!.snapshot.scenario.name}, calculated as ${line.formula} [${rep!.ref}: ${key}].` : c.remedy_type === "non_financial" ? "Non-financial remedy." : "",
    remedy_text: c.remedy_text || (line ? `Payment of ${money(line.value)}.` : ""),
    summary: confirm.summary,
    detail: [confirm.principal ? `Principal argument. ${confirm.principal}` : "", "Facts and chronology.", ...facts, ...alt].filter(Boolean).join("\n\n"),
    attached_evidence: att,
    gaps: ["Drafted with the offline template because AI is not in use for this case. Review wording before approval."],
  };
}

/* ------------------------------------------------------------------ passage finder */

export type Suggestion = { page: number; start: number; end: number; extract: string; why: string; relation: string };
export type Page = { n: number; text: string };

/** Finds where a quoted passage sits in the stored page text; quotes that do not match exactly are dropped. */
export function locate(pages: Page[], page: number, quote: string): Omit<Suggestion, "why" | "relation"> | null {
  // The AI may write "I" where an OCR page says "|": both sides are compared the same way, the stored text is returned.
  const q = readI(quote.trim());
  if (q.length < 12) return null;
  for (const p of [...pages.filter((x) => x.n === page), ...pages.filter((x) => x.n !== page)]) {
    const i = readI(p.text).indexOf(q);
    if (i >= 0) return { page: p.n, start: i, end: i + q.length, extract: p.text.slice(i, i + q.length) };
  }
  // The AI writes a quote on one line; the page may break it across lines (PDF line wraps).
  const loose = new RegExp(q.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"));
  for (const p of pages) {
    const m = loose.exec(readI(p.text));
    if (m) return { page: p.n, start: m.index, end: m.index + m[0].length, extract: p.text.slice(m.index, m.index + m[0].length) };
  }
  return null;
}

/** Without an API key: score sentences by the words they share with the claim. */
export function offlineFind(claim: any, pages: Page[]): (Suggestion & { score: number })[] {
  const stop = new Set("the and for with from that this under claim claims payment amounts amount due contract works work party parties of to in a an by on or be is are".split(" "));
  const words = [...new Set(`${claim.title} ${claim.remedy_text ?? ""}`.toLowerCase().match(/[a-z0-9.-]{3,}/g) || [])].filter((w) => !stop.has(w));
  const out: (Suggestion & { score: number })[] = [];
  for (const p of pages) {
    for (const m of p.text.matchAll(/[^\n.]{20,400}[.\n]?/g)) {
      const text = m[0].trim(), low = text.toLowerCase();
      const score = words.filter((w) => low.includes(w)).length;
      if (score) out.push({ page: p.n, start: m.index! + m[0].indexOf(text), end: m.index! + m[0].indexOf(text) + text.length, extract: text, why: `Mentions ${words.filter((w) => low.includes(w)).join(", ")}.`, relation: "supports", score });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 6);
}

/* ------------------------------------------------------------------ confirm step: argument suggestions */

const ARGS_SCHEMA = { type: "object", additionalProperties: false, required: ["principal", "alternatives"],
  properties: { principal: { type: "string" }, alternatives: { type: "array", items: { type: "string" } } } };

/** Proposes the principal argument and fallbacks for the Confirm step; the person edits before confirming. */
export async function suggestArguments(claimId: number) {
  const inp = gatherClaimInputs(claimId);
  if (!aiOn(inp.claim.case_id)) throw new HttpError(409, "AI is not in use for this case. You can still write the arguments yourself.");
  if (!inp.evidence.length) throw new HttpError(409, "Link at least one evidence item to this claim first.");
  const out = await callClaude(inp.claim.case_id, `For claim ${inp.claim.ref}, propose the principal argument (the single strongest reason the claim should succeed, 1-3 plain sentences citing evidence refs in square brackets) and up to 3 alternative arguments (fallback reasons if the principal one fails, one or two sentences each, citing evidence). Use only the materials. Do not repeat the principal argument as an alternative.`,
    materialsBlock(inp), ARGS_SCHEMA);
  return { engine: MODEL, principal: String(out.principal ?? ""), alternatives: (out.alternatives ?? []).slice(0, 3).map(String) };
}
