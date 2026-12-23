// Cases, their members, the home page and the chronology.
import express from "express";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { all, get, run, tx, audit, J } from "../db.ts";
import { ingestFile } from "../ingest.ts";
import { sourceChanges, aiEnabled, MODEL } from "../ai.ts";
import { caseTodo } from "../todo.ts";
import { fail } from "../errors.ts";
import { text } from "../validate.ts";
import { type Req, need, cid } from "../http.ts";

export const routes = express.Router();

function checkCaseFields(b: any) {
  text(b.title, 500, "Case title"); text(b.reference, 100, "Reference");
  text(b.description, 20_000, "Description"); text(b.outcome_sought, 20_000, "Outcome sought");
  if (Array.isArray(b.parties) && (b.parties.length > 50 || b.parties.some((p: any) => typeof p?.name !== "string" || p.name.length > 300 || (p.role != null && typeof p.role !== "string")))) fail(400, "Each party needs a name (up to 300 characters).");
}

routes.get("/api/me", (req: Req, res) => res.json({ user: req.user, ai: { enabled: aiEnabled(), model: MODEL } }));

routes.get("/api/cases", (req: Req, res) => {
  res.json(all(`SELECT c.*, m.role,
      (SELECT COUNT(*) FROM documents d WHERE d.case_id=c.id AND d.deleted_at IS NULL) AS documents,
      (SELECT COUNT(*) FROM claims k WHERE k.case_id=c.id AND k.deleted_at IS NULL) AS claims,
      (SELECT MAX(at) FROM audit a WHERE a.case_id=c.id) AS last_activity
    FROM cases c JOIN case_members m ON m.case_id=c.id AND m.user_id=? WHERE c.deleted_at IS NULL ORDER BY COALESCE(last_activity, c.created_at) DESC`, req.user.id)
    .map((c) => ({ ...c, parties: J(c.parties, []) })));
});
// Chronology of the case: dated documents plus the team's milestones (reports, approvals, packs).
routes.get("/api/cases/:cid/timeline", (req: Req, res) => {
  need(req, cid(req));
  const id = cid(req);
  const docs = all(`SELECT id, title, library, kind, doc_date date FROM documents WHERE case_id=? AND doc_date IS NOT NULL AND parent_id IS NULL AND deleted_at IS NULL
    AND version_no=(SELECT MAX(version_no) FROM documents d2 WHERE COALESCE(d2.version_group, d2.id)=COALESCE(documents.version_group, documents.id))`, id)
    .map((d) => ({ type: "document", ...d }));
  const reports = all("SELECT id, ref, result, date(created_at) date FROM reports WHERE case_id=? AND scenario_id IN (SELECT id FROM scenarios WHERE deleted_at IS NULL)", id).map((r) => ({ type: "report", ...r }));
  const approvals = all(`SELECT k.id claim_id, k.ref, v.version_no, date(v.approved_at) date FROM claim_versions v JOIN claims k ON k.id=v.claim_id WHERE k.case_id=? AND v.approved_at IS NOT NULL`, id).map((a) => ({ type: "approval", ...a }));
  const packs = all("SELECT id, version_no, date(issued_at) date FROM packs WHERE case_id=?", id).map((p) => ({ type: "pack", ...p }));
  const events = all("SELECT id, event_date date, title, document_id, page, quote FROM events WHERE case_id=? AND deleted_at IS NULL AND (document_id IS NULL OR document_id IN (SELECT id FROM documents WHERE deleted_at IS NULL))", id).map((e) => ({ type: "event", ...e }));
  res.json([...docs, ...events, ...reports, ...approvals, ...packs].sort((a, b) => String(a.date).localeCompare(String(b.date))));
});

// Home: what needs attention across every case the user is on, plus recent activity.
routes.get("/api/home", (req: Req, res) => {
  const cases = all(`SELECT c.id, c.title, c.reference, m.role FROM cases c JOIN case_members m ON m.case_id=c.id AND m.user_id=? WHERE c.deleted_at IS NULL`, req.user.id);
  const todo: any[] = [];
  for (const k of cases) {
    todo.push(...caseTodo(k.id).map((t) => ({ ...t, case_title: k.title })));
    const libs = all("SELECT library, COUNT(*) n FROM documents WHERE case_id=? AND deleted_at IS NULL AND review_status!='reviewed' GROUP BY library ORDER BY n DESC", k.id);
    const unreviewed = libs.reduce((n, l) => n + l.n, 0);
    if (unreviewed) todo.push({ kind: "review", case_id: k.id, case_title: k.title, n: unreviewed, library: libs[0].library });
  }
  const ids = cases.map((k) => k.id);
  const activity = ids.length ? all(`SELECT a.id, a.case_id, a.action, a.detail, a.at, CASE WHEN a.user_id IS NULL THEN 'The app' ELSE u.name END AS name, c.title case_title FROM audit a LEFT JOIN users u ON u.id=a.user_id JOIN cases c ON c.id=a.case_id
    WHERE a.case_id IN (${ids.map(() => "?").join(",")}) ORDER BY a.id DESC LIMIT 15`, ...ids) : [];
  const cards = cases.map((k) => ({ ...k,
    documents: get("SELECT COUNT(*) n FROM documents WHERE case_id=? AND deleted_at IS NULL", k.id).n,
    claims: get("SELECT COUNT(*) n FROM claims WHERE case_id=? AND deleted_at IS NULL", k.id).n,
    approved: get("SELECT COUNT(*) n FROM claims WHERE case_id=? AND deleted_at IS NULL AND status='approved'", k.id).n,
    total: get("SELECT COALESCE(SUM(amount),0) n FROM claims WHERE case_id=? AND deleted_at IS NULL AND relation_type='independent'", k.id).n,
    packs: get("SELECT COUNT(*) n FROM packs WHERE case_id=?", k.id).n,
    last_activity: get("SELECT MAX(at) at FROM audit WHERE case_id=?", k.id).at,
  }));
  res.json({ cases: cases.length, cards, todo, activity });
});

routes.post("/api/cases", (req: Req, res) => {
  const b = req.body;
  if (typeof b.title !== "string" || !b.title.trim()) fail(400, "Enter a case title.");
  if (b.parties !== undefined && !Array.isArray(b.parties)) fail(400, "Parties must be a list.");
  checkCaseFields(b);
  b.title = b.title.trim();
  const id = tx(() => {
    const r = run("INSERT INTO cases (title, reference, description, parties, outcome_sought) VALUES (?,?,?,?,?)", b.title, b.reference ?? null, b.description ?? null, JSON.stringify(b.parties ?? []), b.outcome_sought ?? null);
    run("INSERT INTO case_members (case_id, user_id, role) VALUES (?,?, 'owner')", r.id, req.user.id);
    return r.id;
  });
  audit(id, req.user.id, "case.create");
  res.json({ id });
});
// What this case is waiting on from a person.
routes.get("/api/cases/:cid/todo", (req: Req, res) => {
  need(req, cid(req));
  res.json(caseTodo(cid(req)));
});
// A ready-made case to try the app on: the demo contract, email and ledger, owned by the person who asks.
routes.post("/api/sample-case", async (req: Req, res) => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../demo");
  const files = [["correspondence", "email.eml", "message/rfc822", {}], ["contracts", "contract.pdf", "application/pdf", { title: "Construction Contract - Rimu Bay Apartments Stage 2", docDate: "2025-03-03", parties: ["Rimu Bay Developments Ltd", "Totara Civil Ltd"] }],
    ["financial", "ledger.csv", "text/csv", { title: "Project ledger: claims, schedules and receipts", docDate: "2025-09-30" }]] as const;
  if (!files.every(([, f]) => fs.existsSync(path.join(dir, f)))) fail(404, "The sample files are not installed on this server.");
  const id = tx(() => {
    const r = run("INSERT INTO cases (title, reference, description, parties, outcome_sought) VALUES (?,?,?,?,?)", "Sample: Totara Civil Ltd v Rimu Bay Developments Ltd", "SAMPLE",
      "A practice case: a builder says the owner has not paid for extra fire-stopping work (Variation VO-3) and caused a 21-day delay by delivering steel late. Try the app on it; nothing here is real.",
      JSON.stringify([{ name: "Totara Civil Ltd", role: "Claimant / Contractor" }, { name: "Rimu Bay Developments Ltd", role: "Respondent / Principal" }]),
      "Payment of the amounts due under the Contract with interest, and 21 more days to finish.");
    run("INSERT INTO case_members (case_id, user_id, role) VALUES (?,?, 'owner')", r.id, req.user.id);
    return r.id;
  });
  for (const [library, f, mime, o] of files)
    await ingestFile({ caseId: id, library, userId: req.user.id, ...(o as any) }, f, fs.readFileSync(path.join(dir, f)), mime);
  audit(id, req.user.id, "case.create", { sample: true });
  res.json({ id });
});
routes.get("/api/cases/:cid", (req: Req, res) => {
  const role = need(req, cid(req));
  const c = get("SELECT * FROM cases WHERE id=?", cid(req));
  const counts = Object.fromEntries(all(`SELECT lib library, COUNT(*) n FROM (SELECT library lib FROM documents WHERE case_id=? AND deleted_at IS NULL
      UNION ALL SELECT also_library FROM documents WHERE case_id=? AND deleted_at IS NULL AND also_library IS NOT NULL) GROUP BY lib`, c.id, c.id).map((r) => [r.library, r.n]));
  counts.strategy = get("SELECT COUNT(*) n FROM notes WHERE case_id=? AND deleted_at IS NULL", c.id).n;
  res.json({
    ...c, parties: J(c.parties, []), role, counts,
    members: all("SELECT u.id, u.name, u.email, m.role FROM case_members m JOIN users u ON u.id=m.user_id WHERE m.case_id=? ORDER BY u.id", c.id),
    claims: all("SELECT id, ref, title, amount, status, relation_type, remedy_type FROM claims WHERE case_id=? AND deleted_at IS NULL ORDER BY sort_order, id", c.id),
    stats: {
      evidence: get("SELECT COUNT(*) n FROM evidence WHERE case_id=? AND deleted_at IS NULL", c.id).n,
      claims: get("SELECT COUNT(*) n FROM claims WHERE case_id=? AND deleted_at IS NULL", c.id).n,
      approved: get("SELECT COUNT(*) n FROM claims WHERE case_id=? AND deleted_at IS NULL AND status='approved'", c.id).n,
      reports: get("SELECT COUNT(*) n FROM reports WHERE case_id=? AND scenario_id IN (SELECT id FROM scenarios WHERE deleted_at IS NULL)", c.id).n,
      packs: get("SELECT COUNT(*) n FROM packs WHERE case_id=?", c.id).n,
      fin_claims: get("SELECT COUNT(*) n FROM claims WHERE case_id=? AND deleted_at IS NULL AND remedy_type!='non_financial'", c.id).n,
      transactions: get("SELECT COUNT(*) n FROM transactions WHERE case_id=? AND document_id IN (SELECT id FROM documents WHERE deleted_at IS NULL)", c.id).n,
      stale: all(`SELECT (SELECT inputs FROM claim_versions v WHERE v.claim_id=k.id ORDER BY version_no DESC LIMIT 1) inputs FROM claims k WHERE k.case_id=? AND k.status='approved'`, c.id)
        .filter((r) => r.inputs && sourceChanges(J(r.inputs)).length).length,
      pack_outdated: !!get(`SELECT 1 x FROM claim_versions v JOIN claims k ON k.id=v.claim_id WHERE k.case_id=?
        AND v.approved_at > COALESCE((SELECT MAX(issued_at) FROM packs WHERE case_id=?), '')`, c.id, c.id),
    },
  });
});
routes.patch("/api/cases/:cid", (req: Req, res) => {
  need(req, cid(req), true);
  const b = req.body;
  if (b.title !== undefined && (typeof b.title !== "string" || !b.title.trim())) fail(400, "A case needs a title.");
  if (b.parties !== undefined && !Array.isArray(b.parties)) fail(400, "Parties must be a list.");
  checkCaseFields(b);
  text(b.exec_summary, 20_000, "Executive summary");
  const cur = get("SELECT * FROM cases WHERE id=?", cid(req));
  run("UPDATE cases SET title=?, reference=?, description=?, parties=?, outcome_sought=?, exec_summary=? WHERE id=?",
    b.title ?? cur.title, b.reference ?? cur.reference, b.description ?? cur.description, b.parties ? JSON.stringify(b.parties) : cur.parties, b.outcome_sought ?? cur.outcome_sought,
    b.exec_summary !== undefined ? (String(b.exec_summary).trim() || null) : cur.exec_summary, cur.id);
  audit(cur.id, req.user.id, "case.update");
  res.json({ ok: true });
});
// Whether documents of this case may be sent to the AI. The owner decides; the AI calls themselves check it (callClaude).
routes.put("/api/cases/:cid/ai", (req: Req, res) => {
  need(req, cid(req), true, true);
  if (typeof req.body.on !== "boolean") fail(400, "Choose on or off.");
  run("UPDATE cases SET ai_off=? WHERE id=?", req.body.on ? 0 : 1, cid(req));
  audit(cid(req), req.user.id, req.body.on ? "ai.switch_on" : "ai.switch_off");
  res.json({ ok: true });
});
routes.put("/api/cases/:cid/members", (req: Req, res) => {
  need(req, cid(req), true, true);
  const { user_id, role } = req.body;
  if (!Number.isInteger(user_id)) fail(400, "Choose a person.");
  if (role !== null && !["owner", "editor", "viewer"].includes(role)) fail(400, "Unknown role.");
  if (!get("SELECT 1 FROM users WHERE id=?", user_id)) fail(404, "User not found.");
  tx(() => {
    if (role === null) run("DELETE FROM case_members WHERE case_id=? AND user_id=?", cid(req), user_id);
    else run("INSERT INTO case_members (case_id, user_id, role) VALUES (?,?,?) ON CONFLICT(case_id, user_id) DO UPDATE SET role=excluded.role", cid(req), user_id, role);
    if (!get("SELECT 1 FROM case_members WHERE case_id=? AND role='owner'", cid(req))) fail(400, "A case needs at least one owner.");
  });
  audit(cid(req), req.user.id, "member.set", { user_id, role });
  res.json({ ok: true });
});
