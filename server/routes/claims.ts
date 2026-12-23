// Claims and AI drafting: summarise, confirm, draft, approve.
import express from "express";
import { all, get, run, tx, audit, J } from "../db.ts";
import { suggestClaims } from "../assist.ts";
import { noteView, reportView, summarise, draft, sourceChanges, gatherClaimInputs, snapshotInputs } from "../ai.ts";
import { fail } from "../errors.ts";
import { text, oneOf, num, idsInCase } from "../validate.ts";
import { type Req, need, caseOf, cid } from "../http.ts";

export const routes = express.Router();

const CLAIM_ENUMS = { remedy_type: ["financial", "non_financial", "both"], amount_status: ["provisional", "confirmed"], relation_type: ["independent", "overlaps", "alternative"] } as const;
function checkClaim(b: any, caseId: number, self?: number) {
  text(b.title, 500, "Title"); text(b.ref, 30, "Reference");
  for (const k of ["summary", "detail", "remedy_text", "relation_note", "amount_basis"]) text(b[k], 100_000, k.replace("_", " "));
  oneOf(b.remedy_type, CLAIM_ENUMS.remedy_type, "Remedy"); oneOf(b.amount_status, CLAIM_ENUMS.amount_status, "Amount status"); oneOf(b.relation_type, CLAIM_ENUMS.relation_type, "Relationship");
  if ("amount" in b) b.amount = num(b.amount, "Amount");
  if (b.amount != null && !(b.amount > 0)) fail(400, "The amount claimed must be more than zero. Leave it empty if it is not known yet.");
  if (b.amount_report_id != null) idsInCase("reports", b.amount_report_id, caseId, "Amount report");
  if (b.relation_claim_id != null) { idsInCase("claims", b.relation_claim_id, caseId, "Related claim"); if (Number(b.relation_claim_id) === self) fail(400, "A claim cannot relate to itself."); }
}

/** Refuses to write over changes the person has not seen: `seen` is the updated_at of the claim they started from. */
function claimNotMoved(c: any, seen: unknown, caseId: number) {
  if (seen === undefined || seen === c.updated_at) return;
  const by = get("SELECT u.name FROM audit a JOIN users u ON u.id=a.user_id WHERE a.case_id=? AND json_valid(a.detail) AND json_extract(a.detail, '$.claim')=? ORDER BY a.id DESC LIMIT 1", caseId, c.id)?.name ?? "Someone";
  fail(409, `${by} changed ${c.ref} after you opened it, so your changes were not saved over theirs. Copy anything you want to keep, reload the page and add it again.`);
}

routes.get("/api/cases/:cid/claims", (req: Req, res) => {
  need(req, cid(req));
  res.json(all(`SELECT c.*, (SELECT COUNT(*) FROM evidence_links l JOIN evidence e ON e.id=l.evidence_id WHERE l.claim_id=c.id AND e.deleted_at IS NULL) links,
     EXISTS (SELECT 1 FROM ai_runs r WHERE r.claim_id=c.id AND r.stage='summarise') summarised,
     (SELECT MAX(version_no) FROM claim_versions v WHERE v.claim_id=c.id) approved_version FROM claims c WHERE case_id=? AND c.deleted_at IS NULL ORDER BY sort_order, id`, cid(req)));
});
// AI proposes claims from the case documents. Nothing is created: the user picks which ones to add.
routes.post("/api/cases/:cid/suggest-claims", async (req: Req, res) => {
  need(req, cid(req), true);
  const kase = get("SELECT title, description FROM cases WHERE id=?", cid(req));
  const existing = all("SELECT ref, title FROM claims WHERE case_id=? AND deleted_at IS NULL", cid(req)).map((c) => `${c.ref} ${c.title}`);
  const r = await suggestClaims(cid(req), kase, existing);
  audit(cid(req), req.user.id, "ai.suggest_claims", { engine: r.engine, documents: r.documents, suggested: r.claims.length });
  res.json(r);
});
routes.post("/api/cases/:cid/claims", (req: Req, res) => {
  need(req, cid(req), true);
  const b = req.body;
  if (typeof b.title !== "string" || !b.title.trim()) fail(400, "Give the claim a title.");
  checkClaim(b, cid(req));
  b.title = b.title.trim();
  const n = get("SELECT COUNT(*) n FROM claims WHERE case_id=?", cid(req)).n + 1;
  const r = run(`INSERT INTO claims (case_id, ref, title, remedy_type, amount, amount_status, remedy_text, relation_type, relation_claim_id, relation_note, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    cid(req), b.ref || `C-${String(n).padStart(2, "0")}`, b.title, b.remedy_type ?? "financial", b.amount ?? null, b.amount_status ?? "provisional", b.remedy_text ?? null,
    b.relation_type ?? "independent", b.relation_claim_id ?? null, b.relation_note ?? null, n);
  audit(cid(req), req.user.id, "claim.create", { claim: r.id });
  res.json({ id: r.id });
});
routes.get("/api/claims/:id", (req: Req, res) => {
  const role = need(req, caseOf.claim(req.params.id));
  const id = Number(req.params.id);
  const inp = gatherClaimInputs(id);
  const versions = all("SELECT * FROM claim_versions WHERE claim_id=? ORDER BY version_no DESC", id).map((v) => ({ ...v, content: J(v.content), inputs: J(v.inputs) }));
  const runs = all("SELECT * FROM ai_runs WHERE claim_id=? ORDER BY id DESC", id).map((r) => ({ ...r, inputs: J(r.inputs), output: J(r.output) }));
  const latest = (stage: string) => runs.find((r) => r.stage === stage) || null;
  const confirm = latest("confirm");
  res.json({
    ...inp.claim, role, notes: inp.notes, evidence: inp.evidence, reports: inp.reports,
    summary_run: latest("summarise"), confirm_run: confirm, draft_run: latest("draft"), versions,
    changes_since_approval: versions[0] ? sourceChanges(versions[0].inputs) : [],
    changes_since_confirm: confirm ? sourceChanges(confirm.output) : [],
  });
});
routes.patch("/api/claims/:id", (req: Req, res) => {
  need(req, caseOf.claim(req.params.id), true);
  const c = get("SELECT * FROM claims WHERE id=?", req.params.id), b = req.body;
  const f = ["title", "remedy_type", "amount", "amount_basis", "amount_report_id", "amount_result_key", "amount_status", "remedy_text", "relation_type", "relation_claim_id", "relation_note", "summary", "detail", "attached_evidence"];
  claimNotMoved(c, b.seen, c.case_id);
  checkClaim(b, c.case_id, c.id);
  const vals = f.map((k) => (k in b ? (k === "attached_evidence" && typeof b[k] !== "string" ? JSON.stringify(b[k]) : b[k]) : c[k]));
  // editing an approved claim moves it back to review; the approved version stays in history
  const status = f.some((k) => k in b) && c.status === "approved" ? "in_review" : c.status;
  run(`UPDATE claims SET ${f.map((k) => `${k}=?`).join(", ")}, status=?, updated_at=datetime('now') WHERE id=?`, ...vals, status, c.id);
  audit(c.case_id, req.user.id, "claim.update", { claim: c.id, fields: f.filter((k) => k in b) });
  res.json({ ok: true, updated_at: get("SELECT updated_at FROM claims WHERE id=?", c.id).updated_at });
});

// Move the claim amount to the latest run of the report it cites (same line), e.g. FR-2 v1 -> FR-2 v2.
routes.post("/api/claims/:id/use-latest-report", (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  const claim = get("SELECT * FROM claims WHERE id=?", req.params.id);
  const rep = claim.amount_report_id && reportView(claim.amount_report_id);
  if (!rep || !rep.newer_version_available) fail(400, "The claim already cites the latest report version.");
  const latest = reportView(rep.latest_id)!;
  const key = claim.amount_result_key || "result";
  const line = (latest.snapshot.calculation || []).find((l: any) => l.key === key);
  const amount = line ? line.value : latest.result;
  if (!(amount > 0)) fail(400, `${latest.ref} comes to ${amount}, so it cannot be the amount claimed. Check the calculation in Financial scenarios.`);
  run(`UPDATE claims SET amount_report_id=?, amount_result_key=?, amount=?, status=CASE WHEN status='approved' THEN 'in_review' ELSE status END, updated_at=datetime('now') WHERE id=?`,
    latest.id, line ? key : "result", amount, claim.id);
  audit(c, req.user.id, "claim.update", { claim: claim.id, report: latest.ref });
  res.json({ ok: true, ref: latest.ref, amount });
});

routes.post("/api/claims/:id/summarise", async (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  if (!gatherClaimInputs(Number(req.params.id)).evidence.length) fail(409, "Link at least one evidence item to this claim before summarising.");
  const r = await summarise(Number(req.params.id));
  const row = run("INSERT INTO ai_runs (claim_id, stage, inputs, output, engine, created_by) VALUES (?,?,?,?,?,?)", req.params.id, "summarise", JSON.stringify(r.inputs), JSON.stringify(r.output), r.engine, req.user.id);
  audit(c, req.user.id, "ai.summarise", { claim: req.params.id, engine: r.engine });
  res.json({ id: row.id, ...r });
});

routes.post("/api/claims/:id/confirm", (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  const id = Number(req.params.id), b = req.body;
  if (typeof b.summary !== "string" || !b.summary.trim()) fail(400, "The confirmed summary is empty.");
  text(b.summary, 50_000, "Summary"); text(b.principal, 50_000, "Principal argument");
  if (b.amount_report_id != null) idsInCase("reports", b.amount_report_id, c, "Amount report");
  if (b.alternatives !== undefined && (!Array.isArray(b.alternatives) || b.alternatives.length > 20)) fail(400, "The alternative arguments are not valid.");
  for (const a of b.alternatives ?? []) if (typeof text(a, 20_000, "Alternative argument") !== "string") fail(400, "The alternative arguments are not valid.");
  for (const ids of [b.note_ids, b.evidence_ids, b.report_ids]) if (ids !== undefined && !Array.isArray(ids)) fail(400, "The chosen notes, evidence and reports are not valid.");
  text(b.amount_result_key, 100, "Report line");
  const inp = gatherClaimInputs(id);
  const pick = <T extends { id: number }>(xs: T[], ids: number[]) => xs.filter((x) => ids.includes(x.id));
  const notes = pick(inp.notes as any[], b.note_ids || []), evidence = pick(inp.evidence as any[], b.evidence_ids || []), reports = pick(inp.reports as any[], b.report_ids || []);
  if (!evidence.length) fail(400, "Approve at least one evidence item for the draft.");
  const snap = snapshotInputs({ claim: inp.claim, notes, evidence, reports });
  const output = { summary: b.summary, principal: b.principal ?? "", alternatives: b.alternatives ?? [], note_ids: notes.map((n) => n.id), evidence_ids: evidence.map((e) => e.id), report_ids: reports.map((r) => r.id),
    amount_report_id: b.amount_report_id ?? null, amount_result_key: b.amount_result_key ?? null, ...snap };
  // notes approved for drafting are marked as such in the strategy library
  for (const n of notes) if (n.status === "working") run("UPDATE notes SET status='approved', updated_at=datetime('now') WHERE id=?", n.id);
  output.notes = snapshotInputs({ claim: inp.claim, notes: notes.map((n) => noteView(n.id, id)), evidence: [], reports: [] }).notes;
  const row = run("INSERT INTO ai_runs (claim_id, stage, inputs, output, engine, created_by) VALUES (?,?,?,?,?,?)", id, "confirm", JSON.stringify(snap), JSON.stringify(output), "author", req.user.id);
  run("UPDATE claims SET amount_report_id=COALESCE(?, amount_report_id), amount_result_key=COALESCE(?, amount_result_key) WHERE id=?", b.amount_report_id ?? null, b.amount_result_key ?? null, id);
  audit(c, req.user.id, "claim.confirm", { claim: id, evidence: evidence.map((e: any) => e.ref), notes: notes.length, reports: reports.map((r: any) => r.ref) });
  res.json({ id: row.id, output });
});

routes.post("/api/claims/:id/draft", async (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  const id = Number(req.params.id);
  const conf = get("SELECT * FROM ai_runs WHERE claim_id=? AND stage='confirm' ORDER BY id DESC LIMIT 1", id);
  if (!conf) fail(400, "Confirm the summary and inputs before drafting.");
  const confirm = J(conf.output);
  const r = await draft(id, confirm);
  const o = r.output;
  const rep = confirm.amount_report_id ? reportView(confirm.amount_report_id) : null;
  run(`UPDATE claims SET amount=?, amount_basis=?, remedy_text=?, summary=?, detail=?, attached_evidence=?, status='in_review', updated_at=datetime('now') WHERE id=?`,
    o.amount, o.amount_basis, o.remedy_text, o.summary, o.detail, JSON.stringify(o.attached_evidence), id);
  const row = run("INSERT INTO ai_runs (claim_id, stage, inputs, output, engine, created_by) VALUES (?,?,?,?,?,?)", id, "draft", JSON.stringify({ ...r.inputs, confirm_run: conf.id, amount_report_ref: rep?.ref ?? null }), JSON.stringify(o), r.engine, req.user.id);
  audit(c, req.user.id, "ai.draft", { claim: id, engine: r.engine });
  res.json({ id: row.id, ...r });
});

routes.post("/api/claims/:id/approve", (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  const id = Number(req.params.id);
  const claim = get("SELECT * FROM claims WHERE id=?", id);
  const conf = get("SELECT * FROM ai_runs WHERE claim_id=? AND stage='confirm' ORDER BY id DESC LIMIT 1", id);
  claimNotMoved(claim, req.body.seen, c);
  oneOf(req.body.amount_status, CLAIM_ENUMS.amount_status, "Amount status");
  if (!claim.summary || !claim.detail) fail(400, "The claim needs a summary and detail before approval.");
  // A money claim without an amount would go into the pack as $0.00.
  if (claim.remedy_type !== "non_financial" && !(claim.amount > 0)) fail(400, "Enter the amount claimed before approving. If this claim is not about money, change “What are you asking for?”.");
  const confirm = conf ? J(conf.output) : null;
  const inputs = confirm ? sourceInputsNow(id, confirm) : snapshotInputs(gatherClaimInputs(id));
  const rep = claim.amount_report_id ? reportView(claim.amount_report_id) : null;
  const content = {
    amount: claim.amount, amount_basis: claim.amount_basis, amount_status: req.body.amount_status ?? claim.amount_status, remedy_text: claim.remedy_text,
    amount_report_ref: rep?.ref ?? null, amount_result_key: claim.amount_result_key ?? (rep ? "result" : null),
    summary: claim.summary, detail: claim.detail, attached_evidence: J(claim.attached_evidence, []),
  };
  const v = (get("SELECT MAX(version_no) m FROM claim_versions WHERE claim_id=?", id)?.m || 0) + 1;
  tx(() => {
    run("INSERT INTO claim_versions (claim_id, version_no, content, inputs, approved_by) VALUES (?,?,?,?,?)", id, v, JSON.stringify(content), JSON.stringify(inputs), req.user.id);
    run("UPDATE claims SET status='approved', amount_status=?, updated_at=datetime('now') WHERE id=?", content.amount_status, id);
  });
  audit(c, req.user.id, "claim.approve", { claim: id, version: v });
  res.json({ version_no: v });
});
/** Inputs as they stand now for the materials the author confirmed (what the approved text was written from). */
function sourceInputsNow(claimId: number, confirm: any) {
  const inp = gatherClaimInputs(claimId);
  return snapshotInputs({
    claim: inp.claim,
    notes: inp.notes.filter((n) => confirm.note_ids.includes(n!.id)),
    evidence: inp.evidence.filter((e) => confirm.evidence_ids.includes(e!.id)),
    reports: inp.reports.filter((r) => confirm.report_ids.includes(r!.id)),
  });
}
