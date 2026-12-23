import { HttpError } from "./errors.ts";
import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { db, all, get, run, tx, audit, J } from "./db.ts";
import { ingestFile, ingestFiles, clauseAt, docPages, pdfText, tableLike, LIBRARY_TYPES, mimeFor, type Library, type Upload, type Skipped } from "./ingest.ts";
import { unzip, looksLikeZip } from "./unzip.ts";
import { officePages } from "./office.ts";
import { ocrAvailable, queueReadAgain, resumeOcr, startOcr } from "./ocr.ts";
import { thumbFile, areaFile, areaText, pageTurn, pageWords, pageShapes } from "./thumbs.ts";
import type { Region } from "./png.ts";
import { applyForwards, cleanForwardParties } from "./forward.ts";
import { runScenario, checkScenario, LEDGER_DOCS } from "./finance.ts";
import { suggestLibraries, documentDetails, documentSummary, suggestNotes, suggestCategories, suggestEvents, checkPack, askCase, draftExecSummary, findPassages, suggestClaims, caseDocs, OFF_TOPIC } from "./assist.ts";
import { looksLikeInjection, askQuotaLeft } from "./guard.ts";
import { evidenceView, noteView, reportView, summarise, draft, sourceChanges, gatherClaimInputs, snapshotInputs, aiEnabled, MODEL, suggestArguments } from "./ai.ts";
import { issuePack, packCheck } from "./pack.ts";
import { caseTodo } from "./todo.ts";
import { trashDocument, trashEvidence, trashClaim, trashScenario, trashSimple, trashCase, listTrash, restore, purge, trashCaseOf } from "./trash.ts";
import { sendBlob, displayName, localPath, sizeOnDisk } from "./storage.ts";
import { COOKIE, PUBLIC_USER, readCookie, setSessionCookie, userForToken, createSession, endSession, endAllSessions, hashPassword, verifyPassword,
  passwordProblem, DUMMY_HASH, needsRehash, tooManyAttempts, noteFailedAttempt, clearAttempts, setupNeeded, normEmail, validEmail } from "./auth.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: "5mb" }));
app.use((req, _res, next) => {
  req.body ??= {};
  if (!bodyIsSane(req.body)) return next(new HttpError(400, "The request is too large or too deeply nested."));
  next();
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 2000, fields: 2100 } });
const MAX_UPLOAD = 100 * 1024 * 1024;   // one request; the page sends larger imports in parts (BATCH_BYTES in library.tsx)
// The file types the import reads. Kept in step with OK_EXT in web/pages/library.tsx.
const IMPORTABLE = /\.(eml|msg|pdf|docx|xlsx|txt|csv|png|jpe?g|zip)$/i;
const isZipName = (name: string) => /\.zip$/i.test(name);
/** A zip password from a form: used for this request only, never stored, logged or audited. */
function zipPassword(v: unknown): string | undefined {
  if (v === undefined || v === "") return undefined;
  if (typeof v !== "string" || v.length > 1000) fail(400, "The zip password is not valid.");
  return v as string;
}

import { fail } from "./errors.ts";
import { text, oneOf, num, idsInCase, bodyIsSane } from "./validate.ts";

/* ------------------------------------------------------------------ security headers, same-origin writes */
app.disable("x-powered-by");
// A number is how many proxies to trust: as text, Express would read "1" as an address and log the proxy instead of the visitor.
if (process.env.TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  if (req.secure || process.env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
  // Cookie auth: refuse state-changing requests that a browser sent from another site.
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.header("origin");
    let host = "";
    try { host = origin ? new URL(origin).host : ""; } catch { /* "null" or malformed origin */ }
    if (origin && host !== req.header("host")) return res.status(403).json({ error: "Cross-site request refused." });
    // Browsers that omit Origin still send Sec-Fetch-Site.
    if (!origin && req.header("sec-fetch-site") === "cross-site") return res.status(403).json({ error: "Cross-site request refused." });
  }
  next();
});

/* ------------------------------------------------------------------ accounts and sign-in */
type Req = express.Request & { user?: any };
const clientIp = (req: express.Request) => req.ip || req.socket.remoteAddress || "?";

app.get("/api/auth/state", (req: Req, res) => {
  res.json({ setupNeeded: setupNeeded(), user: userForToken(readCookie(req, COOKIE)) ?? null });
});
app.post("/api/auth/setup", (req: Req, res) => {
  if (!setupNeeded()) fail(409, "This workspace already has an administrator. Sign in instead.");
  const name = String(req.body.name || "").trim(), email = normEmail(req.body.email), pw = req.body.password;
  if (!name) fail(400, "Enter your name.");
  if (!validEmail(email)) fail(400, "Enter a valid email address.");
  const bad = passwordProblem(pw); if (bad) fail(400, bad);
  const id = tx(() => {
    const existing = get("SELECT id FROM users WHERE email=?", email);
    const uid = existing
      ? (run("UPDATE users SET name=?, password_hash=?, is_admin=1, disabled=0 WHERE id=?", name, hashPassword(pw), existing.id), existing.id)
      : run("INSERT INTO users (name, email, password_hash, is_admin) VALUES (?,?,?,1)", name, email, hashPassword(pw)).id;
    // The first administrator takes ownership of any case created before accounts existed.
    run("INSERT OR IGNORE INTO case_members (case_id, user_id, role) SELECT id, ?, 'owner' FROM cases", uid);
    return uid;
  });
  audit(null, id, "account.setup");
  setSessionCookie(req, res, createSession(id));
  res.json({ ok: true });
});
app.post("/api/auth/login", (req: Req, res) => {
  const email = normEmail(req.body.email), ip = clientIp(req), key = `${ip}|${email}`;
  // Per email from one address, and per address over many emails. Never per email alone: that would let anyone lock someone out.
  if (tooManyAttempts(key) || tooManyAttempts(ip, 40)) fail(429, "Too many attempts. Wait 15 minutes and try again.");
  const u = get("SELECT * FROM users WHERE email=?", email);
  // Always run the hash check so an unknown email takes as long as a wrong password.
  const ok = verifyPassword(String(req.body.password || ""), u?.password_hash ?? DUMMY_HASH);
  if (!u || u.disabled || !ok) {
    noteFailedAttempt(key); noteFailedAttempt(ip);
    audit(null, u?.id ?? null, "account.login_failed", { email: email.slice(0, 254), ip: clientIp(req) });
    fail(401, "Email or password is incorrect.");
  }
  clearAttempts(key);
  if (needsRehash(u.password_hash)) run("UPDATE users SET password_hash=? WHERE id=?", hashPassword(String(req.body.password)), u.id);
  audit(null, u.id, "account.login", { ip: clientIp(req) });
  setSessionCookie(req, res, createSession(u.id));
  res.json({ ok: true });
});
app.post("/api/auth/logout", (req: Req, res) => {
  endSession(readCookie(req, COOKIE));
  setSessionCookie(req, res, null);
  res.json({ ok: true });
});

// Everything below needs a signed-in user.
app.use("/api", (req: Req, _res, next) => {
  req.user = userForToken(readCookie(req, COOKIE));
  if (!req.user) return next(new HttpError(401, "Your session has ended. Sign in again."));
  next();
});
const needAdmin = (req: Req) => { if (!req.user.is_admin) fail(403, "Only an administrator can do this."); };

app.post("/api/auth/password", (req: Req, res) => {
  const u = get("SELECT password_hash FROM users WHERE id=?", req.user.id);
  if (!verifyPassword(String(req.body.current || ""), u.password_hash)) fail(400, "Your current password is incorrect.");
  const bad = passwordProblem(req.body.password); if (bad) fail(400, bad);
  run("UPDATE users SET password_hash=? WHERE id=?", hashPassword(req.body.password), req.user.id);
  endAllSessions(req.user.id);
  setSessionCookie(req, res, createSession(req.user.id));
  audit(null, req.user.id, "account.password");
  res.json({ ok: true });
});

app.get("/api/users", (req: Req, res) => {
  // Non-admins only need names and emails to add people to a case.
  res.json(req.user.is_admin ? all(`SELECT ${PUBLIC_USER}, password_hash IS NOT NULL AS can_sign_in FROM users ORDER BY name`)
    : all("SELECT id, name, email FROM users WHERE disabled=0 ORDER BY name"));
});
app.post("/api/users", (req: Req, res) => {
  needAdmin(req);
  const name = String(req.body.name || "").trim(), email = normEmail(req.body.email);
  if (!name) fail(400, "Enter a name.");
  if (!validEmail(email)) fail(400, "Enter a valid email address.");
  if (get("SELECT 1 FROM users WHERE email=?", email)) fail(409, "A user with that email already exists.");
  const bad = passwordProblem(req.body.password); if (bad) fail(400, bad);
  const r = run("INSERT INTO users (name, email, password_hash, is_admin) VALUES (?,?,?,?)", name, email, hashPassword(req.body.password), req.body.is_admin ? 1 : 0);
  audit(null, req.user.id, "user.create", { user_id: r.id, email });
  res.json({ id: r.id });
});
app.patch("/api/users/:id", (req: Req, res) => {
  needAdmin(req);
  const id = Number(req.params.id), b = req.body;
  const u = get("SELECT * FROM users WHERE id=?", id) || fail(404, "User not found.");
  if (id === req.user.id && (b.disabled || b.is_admin === false)) fail(400, "You cannot remove your own administrator access.");
  tx(() => {
    if (typeof b.name === "string" && b.name.trim()) run("UPDATE users SET name=? WHERE id=?", b.name.trim(), id);
    if (b.is_admin !== undefined) run("UPDATE users SET is_admin=? WHERE id=?", b.is_admin ? 1 : 0, id);
    if (b.disabled !== undefined) { run("UPDATE users SET disabled=? WHERE id=?", b.disabled ? 1 : 0, id); if (b.disabled) endAllSessions(id); }
    if (b.password !== undefined) {
      const bad = passwordProblem(b.password); if (bad) fail(400, bad);
      run("UPDATE users SET password_hash=? WHERE id=?", hashPassword(b.password), id);
      endAllSessions(id);
    }
  });
  audit(null, req.user.id, "user.update", { user_id: id, email: u.email, fields: Object.keys(b).filter((k) => k !== "password").concat(b.password ? ["password reset"] : []) });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ case permissions */
function roleIn(caseId: number, userId: number): string | null {
  return get("SELECT role FROM case_members WHERE case_id=? AND user_id=?", caseId, userId)?.role ?? null;
}
function need(req: Req, caseId: number, write = false, owner = false) {
  if (!caseId) fail(404, "Not found");
  const r = roleIn(caseId, req.user.id);
  if (!r) fail(403, "You do not have access to this case.");
  if (get("SELECT deleted_at FROM cases WHERE id=?", caseId)?.deleted_at) fail(404, "This case is in the Trash. Its owner can restore it from the Cases page.");
  if (owner && r !== "owner") fail(403, "Only a case owner can do this.");
  if (write && r === "viewer") fail(403, "Your role on this case is read-only.");
  return r;
}
const caseOf = {
  // Items in the Trash are not found, so no route can read or change them until they are restored.
  document: (id: any) => get("SELECT case_id FROM documents WHERE id=? AND deleted_at IS NULL", id)?.case_id,
  evidence: (id: any) => get("SELECT case_id FROM evidence WHERE id=? AND deleted_at IS NULL", id)?.case_id,
  claim: (id: any) => get("SELECT case_id FROM claims WHERE id=? AND deleted_at IS NULL", id)?.case_id,
  note: (id: any) => get("SELECT case_id FROM notes WHERE id=? AND deleted_at IS NULL", id)?.case_id,
  scenario: (id: any) => get("SELECT case_id FROM scenarios WHERE id=? AND deleted_at IS NULL", id)?.case_id,
  report: (id: any) => get("SELECT r.case_id FROM reports r JOIN scenarios s ON s.id=r.scenario_id WHERE r.id=? AND s.deleted_at IS NULL", id)?.case_id,
  link: (id: any) => get("SELECT e.case_id FROM evidence_links l JOIN evidence e ON e.id=l.evidence_id JOIN claims c ON c.id=l.claim_id WHERE l.id=? AND e.deleted_at IS NULL AND c.deleted_at IS NULL", id)?.case_id,
  pack: (id: any) => get("SELECT case_id FROM packs WHERE id=?", id)?.case_id,
  event: (id: any) => get("SELECT case_id FROM events WHERE id=? AND deleted_at IS NULL", id)?.case_id,
  highlight: (id: any) => get("SELECT h.case_id FROM highlights h JOIN documents d ON d.id=h.document_id WHERE h.id=? AND d.deleted_at IS NULL", id)?.case_id,
};
const cid = (req: Req) => Number(req.params.cid);

/* ------------------------------------------------------------------ users and cases */
function checkCaseFields(b: any) {
  text(b.title, 500, "Case title"); text(b.reference, 100, "Reference");
  text(b.description, 20_000, "Description"); text(b.outcome_sought, 20_000, "Outcome sought");
  if (Array.isArray(b.parties) && (b.parties.length > 50 || b.parties.some((p: any) => typeof p?.name !== "string" || p.name.length > 300 || (p.role != null && typeof p.role !== "string")))) fail(400, "Each party needs a name (up to 300 characters).");
}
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

app.get("/api/me", (req: Req, res) => res.json({ user: req.user, ai: { enabled: aiEnabled(), model: MODEL } }));

app.get("/api/cases", (req: Req, res) => {
  res.json(all(`SELECT c.*, m.role,
      (SELECT COUNT(*) FROM documents d WHERE d.case_id=c.id AND d.deleted_at IS NULL) AS documents,
      (SELECT COUNT(*) FROM claims k WHERE k.case_id=c.id AND k.deleted_at IS NULL) AS claims,
      (SELECT MAX(at) FROM audit a WHERE a.case_id=c.id) AS last_activity
    FROM cases c JOIN case_members m ON m.case_id=c.id AND m.user_id=? WHERE c.deleted_at IS NULL ORDER BY COALESCE(last_activity, c.created_at) DESC`, req.user.id)
    .map((c) => ({ ...c, parties: J(c.parties, []) })));
});
// Chronology of the case: dated documents plus the team's milestones (reports, approvals, packs).
app.get("/api/cases/:cid/timeline", (req: Req, res) => {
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
app.get("/api/home", (req: Req, res) => {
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

app.post("/api/cases", (req: Req, res) => {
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
app.get("/api/cases/:cid/todo", (req: Req, res) => {
  need(req, cid(req));
  res.json(caseTodo(cid(req)));
});
// A ready-made case to try the app on: the demo contract, email and ledger, owned by the person who asks.
app.post("/api/sample-case", async (req: Req, res) => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../demo");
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
app.get("/api/cases/:cid", (req: Req, res) => {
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
app.patch("/api/cases/:cid", (req: Req, res) => {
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
app.put("/api/cases/:cid/ai", (req: Req, res) => {
  need(req, cid(req), true, true);
  if (typeof req.body.on !== "boolean") fail(400, "Choose on or off.");
  run("UPDATE cases SET ai_off=? WHERE id=?", req.body.on ? 0 : 1, cid(req));
  audit(cid(req), req.user.id, req.body.on ? "ai.switch_on" : "ai.switch_off");
  res.json({ ok: true });
});
app.put("/api/cases/:cid/members", (req: Req, res) => {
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

/* ------------------------------------------------------------------ libraries / documents */

app.get("/api/cases/:cid/documents", (req: Req, res) => {
  need(req, cid(req));
  const q = req.query as Record<string, string>;
  const where = ["d.case_id=?", "d.deleted_at IS NULL"]; const p: any[] = [cid(req)];
  // A document shows in its own library and in the one it is also shown in (the same document, not a copy).
  if (q.library) { where.push("(d.library=? OR d.also_library=?)"); p.push(q.library, q.library); }
  if (q.status) { where.push("d.review_status=?"); p.push(q.status); }
  if (q.important === "1") where.push("d.important=1");
  if (q.from) { where.push("d.doc_date>=?"); p.push(q.from); }
  if (q.to) { where.push("d.doc_date<=?"); p.push(q.to); }
  // nodate=1 lists the undated documents a date filter leaves out, so the page can say they are hidden.
  if (q.nodate === "1") where.push("d.doc_date IS NULL");
  if (q.party) { where.push("(d.parties LIKE ? OR d.sender LIKE ? OR d.recipients LIKE ?)"); p.push(`%${q.party}%`, `%${q.party}%`, `%${q.party}%`); }
  if (q.q) { where.push("(d.title LIKE ? OR d.pages LIKE ? OR d.subject LIKE ?)"); p.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
  if (q.claim) { where.push("d.id IN (SELECT e.document_id FROM evidence e JOIN evidence_links l ON l.evidence_id=e.id WHERE l.claim_id=? AND e.deleted_at IS NULL)"); p.push(q.claim); }
  if (q.latest !== "0") where.push("d.version_no = (SELECT MAX(version_no) FROM documents x WHERE x.version_group=d.version_group)");
  const rows = all(`SELECT d.id, d.library, d.title, d.kind, d.version_no, d.version_label, d.version_group, d.parent_id, d.from_zip, d.zip_name, d.also_library, d.doc_date, d.parties, d.sender, d.recipients, d.subject, d.thread_id,
      CASE WHEN d.forwarded LIKE '{%' THEN json_extract(d.forwarded, '$.chain[0].from') END forwarded_by,
      d.important, d.review_status, d.created_at,
      (SELECT p.title FROM documents p WHERE p.id=d.parent_id AND p.deleted_at IS NULL) parent_title,
      (SELECT p.doc_date FROM documents p WHERE p.id=d.parent_id AND p.deleted_at IS NULL) parent_date,
      (SELECT COUNT(*) FROM documents a WHERE a.parent_id=d.id AND a.deleted_at IS NULL) attachment_count,
      -- Text a person can select (not an image, a table, or a file kept as the original only).
      (d.kind NOT IN ('image', 'csv') AND EXISTS (SELECT 1 FROM json_each(d.pages) pg
        WHERE json_extract(pg.value, '$.label') IS NOT 'Original file only' AND length(trim(COALESCE(json_extract(pg.value, '$.text'), ''))) > 0)) has_text,
      (SELECT COUNT(*) FROM evidence e WHERE e.document_id=d.id AND e.deleted_at IS NULL) evidence_count,
      (SELECT GROUP_CONCAT(DISTINCT c.ref) FROM evidence e JOIN evidence_links l ON l.evidence_id=e.id JOIN claims c ON c.id=l.claim_id WHERE e.document_id=d.id AND e.deleted_at IS NULL AND c.deleted_at IS NULL) claim_refs
    FROM documents d WHERE ${where.join(" AND ")} ORDER BY COALESCE(d.doc_date, d.created_at) DESC, d.id DESC`, ...p);
  res.json(rows.map((r) => ({ ...r, parties: J(r.parties, []) })));
});

/** Runs before the files are read into memory: who may write here, and how much one request may hold. */
const mayUpload = (req: Req, _res: express.Response, next: express.NextFunction) => {
  need(req, cid(req), true);
  if (Number(req.header("content-length") ?? 0) > MAX_UPLOAD) fail(413, "These files are more than 100 MB together. Import them in smaller groups.");
  next();
};
app.post("/api/cases/:cid/documents", mayUpload, upload.array("files"), async (req: Req, res) => {
  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) fail(400, "No file uploaded");
  // One library for the whole batch, or one per file (Add documents sorts each file on its own).
  const LIBRARIES = ["correspondence", "contracts", "legal", "reports", "financial"];
  const perFile = req.body.libraries === undefined ? null : ([] as unknown[]).concat(req.body.libraries);
  if (perFile && perFile.length !== files.length) fail(400, "Choose a library for each file.");
  const libs = (perFile ?? files.map(() => req.body.library)) as Library[];
  if (!libs.every((l) => typeof l === "string" && LIBRARIES.includes(l))) fail(400, "Unknown library");
  if (req.body.version_of && caseOf.document(req.body.version_of) !== cid(req)) fail(400, "The earlier version is not a document in this case.");
  if (req.body.doc_date && !/^\d{4}-\d{2}-\d{2}$/.test(req.body.doc_date)) fail(400, "Enter the date as YYYY-MM-DD.");
  text(req.body.title, 500, "Title"); text(req.body.version_label, 100, "Version label"); text(req.body.parties, 5000, "Parties");
  // Check every file's type before reading any; ingestFiles then reads them all before storing anything.
  const refused = files.find((f) => !IMPORTABLE.test(f.originalname));
  if (refused) fail(400, `${refused.originalname} cannot be imported. Use emails (.eml or Outlook .msg), PDF, Word (.docx), Excel (.xlsx), text, CSV, JPG/PNG images, or a .zip of them.`);
  const hasZip = files.some((f) => isZipName(f.originalname));
  if (hasZip && req.body.version_of) fail(400, "A zip cannot be a new version of a document. Import the file itself.");
  const password = zipPassword(req.body.password);
  req.body.password = undefined;
  // A zip is opened here and each file in it goes through the same import as a file chosen on its own.
  const uploads: Upload[] = [];
  const unzipped: Skipped[] = [];
  const zips: { name: string; files: number; attached?: boolean }[] = [];
  for (const [i, f] of files.entries()) {
    if (!isZipName(f.originalname)) { uploads.push({ name: f.originalname, buf: f.buffer, mime: f.mimetype, library: libs[i] }); continue; }
    const types = LIBRARY_TYPES[libs[i]];
    const z = await unzip(f.originalname, f.buffer, { password, reject: (n) =>
      isZipName(n) ? "a zip inside a zip, which is not opened" : types.includes(path.extname(n).toLowerCase()) ? null : `not a file type this library takes (${types.join(", ")})` });
    zips.push({ name: f.originalname, files: z.files.length });
    unzipped.push(...z.skipped.map((s) => ({ name: `${s.name} (in ${f.originalname})`, reason: s.reason })));
    uploads.push(...z.files.map((x) => ({ name: x.name, buf: x.buf, mime: mimeFor(x.name), library: libs[i], fromZip: true, zipName: f.originalname })));
  }
  const r = uploads.length ? await ingestFiles({ caseId: cid(req), library: libs[0], userId: req.user.id, title: files.length === 1 && !hasZip ? req.body.title || undefined : undefined,
    versionOf: req.body.version_of ? Number(req.body.version_of) : null, versionLabel: req.body.version_label || undefined, docDate: req.body.doc_date || undefined,
    parties: req.body.parties ? String(req.body.parties).split(",").map((s) => s.trim()).filter(Boolean) : undefined },
    uploads) : { ids: [], skipped: [], unpacked: [], ledgers: [] };
  const ids = r.ids, skipped = [...unzipped, ...r.skipped];
  // Zip attachments of the imported emails that were unpacked on import, alongside the zips dropped here.
  zips.push(...r.unpacked.map((u) => ({ name: u.name, files: u.files, attached: true })));
  if (ids.length || zips.length) audit(cid(req), req.user.id, "document.import", { ids, skipped: skipped.length ? skipped.map((x) => x.name) : undefined, zips: zips.length ? zips : undefined });
  res.json({ ids, skipped, ledgers: r.ledgers });
});

// Unpacks a zip attached to an email: its files become attachments of the same email.
app.post("/api/documents/:id/unpack", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  const password = zipPassword(req.body?.password);
  if (req.body) req.body.password = undefined;
  const d = get("SELECT id, title, library, parent_id, file_path, from_zip FROM documents WHERE id=?", req.params.id);
  const email = d.parent_id ? get("SELECT id, kind, thread_id, sender, doc_date FROM documents WHERE id=? AND deleted_at IS NULL", d.parent_id) : null;
  const name = String(d.title).replace(/ \(attachment to: [^]*\)$/, "");
  if (!email || email.kind !== "email" || !isZipName(name)) fail(400, "Only a .zip attached to an email can be unpacked here. Import other zips from a library.");
  if (d.from_zip) fail(400, "This zip came out of another zip, so it is not opened.");
  if (get("SELECT 1 FROM documents WHERE from_zip=? AND deleted_at IS NULL", d.id)) fail(400, "This zip has already been unpacked: its files are in the email's attachments.");
  const file = d.file_path ? await localPath(d.file_path) : null;
  if (!file) fail(404, "The stored file is missing.");
  const buf = fs.readFileSync(file!);
  if (!looksLikeZip(buf)) fail(400, `${name} is not a zip file that can be opened.`);
  const z = await unzip(name, buf, { password, reject: () => null });
  const r = z.files.length ? await ingestFiles({ caseId: c, library: d.library, userId: req.user.id },
    z.files.map((x) => ({ name: x.name, buf: x.buf, mime: mimeFor(x.name), library: d.library })),
    { id: email.id, thread_id: email.thread_id, sender: email.sender, doc_date: email.doc_date, fromZip: d.id }) : { ids: [], skipped: [] };
  const skipped = [...z.skipped, ...r.skipped];
  if (!r.ids.length) fail(400, `${name} has no files that can be added${skipped.length ? ` (${skipped.map((s) => `${s.name}: ${s.reason}`).join("; ")})` : ""}.`);
  audit(c, req.user.id, "document.unpack", { document: d.id, zip: name, files: r.ids.length, ids: r.ids, skipped: skipped.length ? skipped.map((x) => x.name) : undefined });
  res.json({ ids: r.ids, skipped });
});

// Suggests passages that bear on a claim, in one document or in the whole case. Nothing is saved: the user picks what to keep.
app.post("/api/documents/:id/suggest", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  if (caseOf.claim(req.body?.claim_id) !== c) fail(400, "Choose a claim in this case.");
  const d = get("SELECT id, title, library, doc_date, pages, kind FROM documents WHERE id=?", req.params.id);
  if (d.kind === "image" || d.kind === "csv") fail(400, "Passages can only be found in text documents.");
  const claim = get("SELECT id, ref, title, summary, remedy_text FROM claims WHERE id=?", req.body.claim_id);
  const r = await findPassages(c, claim, [{ ...d, pages: J(d.pages, []).filter((p: any) => p.text?.trim()) }]);
  const passages = r.results[0]?.passages ?? [];
  audit(c, req.user.id, "ai.find_passages", { document: d.id, claim: claim.id, engine: r.engine, found: passages.length });
  res.json({ engine: r.engine, passages, partial: r.partial });
});
app.post("/api/claims/:id/find-evidence", async (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  const claim = get("SELECT id, ref, title, summary, remedy_text FROM claims WHERE id=?", req.params.id);
  const docs = caseDocs(c);
  if (!docs.length) fail(400, "There are no text documents in this case yet. Import a contract or correspondence first.");
  const r = await findPassages(c, claim, docs);
  const saved = all("SELECT document_id, location FROM evidence WHERE case_id=? AND deleted_at IS NULL AND document_id IS NOT NULL", c).map((e) => ({ doc: e.document_id, loc: J(e.location, {}) }));
  const results = r.results.map((x) => ({ ...x, passages: x.passages.filter((p) => !saved.some((e) => e.doc === x.document.id && e.loc.page === p.page && e.loc.start < p.end && e.loc.end > p.start)) })).filter((x) => x.passages.length);
  audit(c, req.user.id, "ai.find_passages", { claim: claim.id, documents: docs.length, engine: r.engine, found: results.reduce((n, x) => n + x.passages.length, 0) });
  res.json({ engine: r.engine, documents: docs.length, partial: r.partial, missed: r.missed, results });
});
/** One attachment row on its email's page: type, size, pages and how its text was read, without the text itself. */
function attachmentView(a: any) {
  const pages = J(a.pages, []) as any[];
  const count = (s: string) => pages.filter((p) => p.meta?.ocr === s).length;
  const ocr = a.kind !== "pdf" ? null : count("pending") ? { state: "pending", pages: count("pending") }
    : count("done") ? { state: "done", pages: count("done") } : count("none") ? { state: "none", pages: count("none") } : null;
  return { id: a.id, title: a.title, kind: a.kind, size: a.size, from_zip: a.from_zip, page_count: a.kind === "pdf" ? pages.length : null, ocr };
}
const liveDocument = (id: unknown) => get("SELECT * FROM documents WHERE id=? AND deleted_at IS NULL", id) ?? fail(404, "This document is not here. It may be in the Trash of its case.");
app.get("/api/documents/:id", async (req: Req, res) => {
  const d = liveDocument(req.params.id);
  const role = need(req, d.case_id);
  const isPdf = d.kind === "pdf" && d.file_path;
  const drawn = isPdf ? await pageShapes(d.id, d.file_path, J(d.pages, []).length) : { shapes: {}, turns: {} };
  const evidence = all("SELECT id FROM evidence WHERE document_id=? AND deleted_at IS NULL ORDER BY id", d.id).map((r) => evidenceView(r.id));
  const highlights = all(`SELECT id, page, start, "end", extract, region FROM highlights WHERE document_id=? ORDER BY page, start`, d.id).map((h) => ({ ...h, region: h.region ? J(h.region, null) : null }));
  res.json({
    ...d, file_path: undefined, original_only: originalOnly(d), role, parties: J(d.parties, []), pages: J(d.pages, []), evidence, highlights, shapes: drawn.shapes, turns: drawn.turns,
    forwarded: d.forwarded ? J(d.forwarded, null) : null,
    versions: all("SELECT id, version_no, version_label, created_at FROM documents WHERE version_group=? AND deleted_at IS NULL ORDER BY version_no", d.version_group),
    thread: d.thread_id ? all("SELECT id, title, sender, doc_date, kind, parent_id FROM documents WHERE case_id=? AND thread_id=? AND parent_id IS NULL AND deleted_at IS NULL ORDER BY doc_date, id", d.case_id, d.thread_id) : [],
    attachments: all("SELECT id, title, kind, size, from_zip, pages FROM documents WHERE parent_id=? AND deleted_at IS NULL ORDER BY id", d.id).map(attachmentView),
    parent: d.parent_id ? get("SELECT id, title FROM documents WHERE id=? AND deleted_at IS NULL", d.parent_id) ?? null : null,
    // A .zip attached to an email (not one that came out of another zip) can be unpacked once.
    zip: d.parent_id && !d.from_zip && /\.zip$/i.test(String(d.title).replace(/ \(attachment to: [^]*\)$/, ""))
      ? { unpacked: !!get("SELECT 1 FROM documents WHERE from_zip=? AND deleted_at IS NULL", d.id) } : null,
    transactions: d.kind === "csv" ? all("SELECT * FROM transactions WHERE document_id=? ORDER BY row_no", d.id) : [],
  });
});
app.get("/api/documents/:id/file", async (req: Req, res) => {
  const d = liveDocument(req.params.id);
  need(req, d.case_id);
  // Only types the browser renders safely are shown inline; anything else (HTML, SVG, ...) downloads.
  const safe = /^(application\/pdf|image\/(png|jpe?g|gif|webp)|text\/plain)$/.test(d.mime || "");
  if (!d.file_path) fail(404, "This document has no stored file.");
  res.setHeader("Content-Type", safe ? d.mime : "application/octet-stream");
  res.setHeader("Content-Disposition", `${safe ? "inline" : "attachment"}; filename="${displayName(d.file_path)}"`);
  await sendBlob(res, d.file_path);
});
/** A Word or Excel file imported before the app could read them: only the original was kept. */
const originalOnly = (d: any) => d.kind === "text" && !!d.file_path && /\.(docx|xlsx)$/i.test(d.file_path) && J(d.pages, [])[0]?.label === "Original file only";
// Read the scanned pages again with the current OCR. Pages with evidence or important passages keep their text.
// Read again: scanned pages with OCR, table pages with their layout (each row on one line).
app.post("/api/documents/:id/ocr-again", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  const d = get("SELECT id, kind, file_path, pages FROM documents WHERE id=?", req.params.id);
  if (originalOnly(d)) {
    const file = await localPath(d.file_path);
    if (!file) fail(404, "The stored file is missing.");
    const pages = await officePages(displayName(d.file_path), fs.readFileSync(file!));
    // Only our own "cannot be shown here" line is replaced: there is no document text to keep.
    run("UPDATE documents SET pages=? WHERE id=?", JSON.stringify(pages), d.id);
    audit(c, req.user.id, "document.read_text", { document: d.id });
    return res.json({ read: true });
  }
  if (d.kind !== "pdf") fail(400, "Only PDF documents can be read again.");
  let layout: string[] | null = null;
  if ((J(d.pages, []) as any[]).some((p) => !p.meta?.ocr && p.meta?.layout !== "table" && tableLike(p.text))) {
    const file = d.file_path ? await localPath(d.file_path) : null;
    if (!file) fail(404, "The stored file is missing.");
    layout = pdfText(file!, true);
  }
  const ocr = ocrAvailable();
  const r = tx(() => {
    const out = queueReadAgain(d.id, layout, ocr);
    if (out.queued || out.tables) audit(c, req.user.id, "document.ocr_again", { document: d.id, ...out });
    return out;
  });
  if (!r.queued && !r.tables) fail(400, r.kept ? "Every page to read again has evidence or important passages, so none was changed."
    : ocr ? "This document has no scanned pages or tables to read again." : "This document has no tables to read again, and text recognition (OCR) is not installed on this server.");
  if (r.queued) startOcr();
  res.json(r);
});
// The page panel's small page images (PDFs only). Rendered once, then cached; the browser keeps them a day.
app.get("/api/documents/:id/thumbs/:n", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c);
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 1 || n > 100_000) fail(400, "The page number is not valid.");
  const d = get("SELECT id, kind, file_path, pages FROM documents WHERE id=?", req.params.id);
  if (d.kind !== "pdf" || !d.file_path || !J(d.pages, []).some((p: any) => p.n === n)) fail(404, "There is no such page.");
  const file = await thumbFile(d.id, d.file_path, n);
  if (!file) fail(404, "The stored file is missing.");
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.type("png").sendFile(file!);
});
/* Areas of a page image (PDF pages, JPG and PNG files): cut from the stored file, which is never changed. */
/** The page and area asked for, checked against the document, or a 400. */
function areaOf(d: any, b: any): { page: number; region: Region } {
  if (d.kind !== "pdf" && d.kind !== "image") fail(400, "Areas can be chosen only on PDF pages and images.");
  const page = Number(b.page);
  if (!Number.isInteger(page) || (d.kind === "image" ? page !== 1 : !J(d.pages, []).some((p: any) => p.n === page))) fail(400, "Page not found");
  const r = b.region ?? b, v = ["x", "y", "w", "h"].map((k) => Number(r?.[k]));
  if (v.some((n) => !Number.isFinite(n) || n < 0 || n > 1)) fail(400, "The area is not valid.");
  const [x, y, w, h] = v.map((n) => Math.round(n * 10000) / 10000);
  if (w < 0.01 || h < 0.01) fail(400, "Draw a larger area.");
  if (x + w > 1.0001 || y + h > 1.0001) fail(400, "The area is not valid.");
  // The page image the area was drawn on, turned upright by this many degrees (none for older areas).
  const turn = Number(r?.turn ?? 0);
  if (![0, 90, 180, 270].includes(turn)) fail(400, "The area is not valid.");
  return { page, region: { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y), ...(turn ? { turn } : {}) } };
}
async function areaPng(d: any, b: any) {
  const a = areaOf(d, b);
  if (!d.file_path) fail(404, "The stored file is missing.");
  const file = await areaFile(d.id, d.file_path, d.kind, a.page, a.region);
  if (!file) fail(404, "The stored file is missing.");
  return file!;
}
app.get("/api/documents/:id/area", async (req: Req, res) => {
  const d = get("SELECT id, case_id, kind, file_path, pages FROM documents WHERE id=? AND deleted_at IS NULL", req.params.id);
  if (!d) fail(404, "Not found");
  need(req, d.case_id);
  const file = await areaPng(d, req.query);
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.type("png").sendFile(file);
});
// How far a PDF page's image is turned to stand upright (from the OCR orientation check), so areas are drawn on it.
app.get("/api/documents/:id/turn", async (req: Req, res) => {
  const d = get("SELECT id, case_id, kind, file_path, pages FROM documents WHERE id=? AND deleted_at IS NULL", req.params.id);
  if (!d) fail(404, "Not found");
  need(req, d.case_id);
  const n = Number(req.query.page);
  if (!Number.isInteger(n) || !(d.kind === "image" ? n === 1 : J(d.pages, []).some((p: any) => p.n === n))) fail(400, "Page not found");
  res.json({ turn: d.file_path ? await pageTurn(d.id, d.file_path, d.kind, n, true) : 0 });
});
// The text layer of a PDF page shown as its image: each word's box on the upright image, tied to the page text.
app.get("/api/documents/:id/words", async (req: Req, res) => {
  const d = get("SELECT id, case_id, kind, file_path, pages FROM documents WHERE id=? AND deleted_at IS NULL", req.params.id);
  if (!d) fail(404, "Not found");
  need(req, d.case_id);
  const n = Number(req.query.page), page = d.kind === "pdf" ? J(d.pages, []).find((p: any) => p.n === n) : null;
  if (!Number.isInteger(n) || !page) fail(400, "Page not found");
  if (!d.file_path) { res.json({ turn: 0, words: [] }); return; }
  const r = await pageWords(d.id, d.file_path, n, String(page.text || ""), page.meta?.ocr === "done");
  res.setHeader("Cache-Control", "private, no-cache");
  res.json(r);
});
// Only a caption for the user to check: the area's image is the evidence.
app.post("/api/documents/:id/area-text", async (req: Req, res) => {
  const d = get("SELECT id, case_id, kind, file_path, pages FROM documents WHERE id=? AND deleted_at IS NULL", req.params.id);
  if (!d) fail(404, "Not found");
  need(req, d.case_id, true);
  res.json({ text: await areaText(await areaPng(d, req.body ?? {})) });
});

app.patch("/api/documents/:id", (req: Req, res) => {
  const d = liveDocument(req.params.id);
  need(req, d.case_id, true);
  const b = req.body;
  if (b.review_status != null && !["unreviewed", "in_review", "reviewed"].includes(b.review_status)) fail(400, "Unknown review status.");
  if (b.title != null && (typeof b.title !== "string" || !b.title.trim() || b.title.length > 500)) fail(400, "Enter a title of up to 500 characters.");
  oneOf(b.library, ["correspondence", "contracts", "legal", "reports", "financial"] as const, "Library");
  // Show in library: one more library the document also shows in. A zip attached to an email stays under it.
  if (b.also_library !== undefined && b.also_library !== null && b.also_library !== "") oneOf(b.also_library, ["correspondence", "contracts", "legal", "reports", "financial"] as const, "Library");
  if (b.also_library && d.parent_id && /\.zip$/i.test(d.title)) fail(400, "A zip stays under its email. Unpack it and choose a library for the files inside.");
  const lib = b.library ?? d.library;
  const also = b.also_library === undefined ? d.also_library : b.also_library || null;
  if (b.doc_date != null && b.doc_date !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(b.doc_date)) fail(400, "Enter the date as YYYY-MM-DD.");
  if (b.parties != null && (!Array.isArray(b.parties) || b.parties.length > 50 || b.parties.some((p: any) => typeof p !== "string" || p.length > 300))) fail(400, "Parties must be a list of names.");
  run("UPDATE documents SET important=?, review_status=?, title=?, doc_date=?, parties=?, library=?, also_library=? WHERE id=?",
    b.important != null ? (b.important ? 1 : 0) : d.important, b.review_status ?? d.review_status, b.title?.trim() ?? d.title, b.doc_date === "" ? null : b.doc_date ?? d.doc_date, b.parties ? JSON.stringify(b.parties) : d.parties, lib, also === lib ? null : also, d.id);
  audit(d.case_id, req.user.id, "document.update", { id: d.id, ...b });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ optional AI helpers (they only propose; people save) */

// Show in library: a suggested second library for each document (just imported, unpacked, or one asked about).
// An email stands for its attachments; a zip attached to an email stays under it. Nothing is saved here.
app.post("/api/cases/:cid/library-suggestions", async (req: Req, res) => {
  need(req, cid(req), true);
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some((i: unknown) => !Number.isInteger(i))) fail(400, "The documents are not valid.");
  const rows = all(`SELECT d.id, d.title, d.kind, d.pages, d.library, d.also_library, d.parent_id, d.zip_name,
        (SELECT COUNT(*) FROM documents a WHERE a.parent_id=d.id AND a.deleted_at IS NULL) kids
      FROM documents d WHERE d.case_id=? AND d.deleted_at IS NULL
        AND (d.id IN (SELECT value FROM json_each(?)) OR d.parent_id IN (SELECT value FROM json_each(?))) ORDER BY d.id`,
    cid(req), JSON.stringify(ids), JSON.stringify(ids))
    .filter((d) => !(d.parent_id && /\.zip$/i.test(d.title)) && !(d.kind === "email" && d.kids > 0 && ids.length > 1));
  const items = rows.map((d) => ({ id: d.id, title: d.title, kind: d.kind, library: d.library, pages: J(d.pages, []) }));
  const sugg = await suggestLibraries(cid(req), items);
  res.json(rows.map((d, i) => ({ id: d.id, title: d.title, kind: d.kind, library: d.library, current: d.also_library ?? "",
    attachment: !!d.parent_id, zip_name: d.zip_name, suggest: sugg[i].library === d.library ? "" : sugg[i].library, why: sugg[i].why, engine: sugg[i].engine })));
});

app.post("/api/documents/:id/ai-details", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  const d = get("SELECT title, library, kind, pages, forwarded FROM documents WHERE id=?", req.params.id);
  const r = await documentDetails(c, { ...d, pages: J(d.pages, []), forwarded: d.forwarded ? J(d.forwarded, null) : null });
  audit(c, req.user.id, "ai.document_details", { document: Number(req.params.id) });
  res.json(r);
});
// A summary only shows; nothing is saved, so readers may ask for one too.
app.post("/api/documents/:id/ai-summary", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c);
  const d = get("SELECT title, library, pages FROM documents WHERE id=?", req.params.id);
  const r = await documentSummary(c, { ...d, pages: J(d.pages, []) });
  audit(c, req.user.id, "ai.document_summary", { document: Number(req.params.id), points: r.points.length });
  res.json(r);
});
app.post("/api/cases/:cid/ai-notes", async (req: Req, res) => {
  need(req, cid(req), true);
  const r = await suggestNotes(cid(req), get("SELECT title, description FROM cases WHERE id=?", cid(req)));
  audit(cid(req), req.user.id, "ai.suggest_notes", { suggested: r.notes.length });
  res.json(r);
});
app.post("/api/documents/:id/ai-categories", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  const r = await suggestCategories(c, Number(req.params.id));
  audit(c, req.user.id, "ai.suggest_categories", { document: Number(req.params.id), suggested: r.rows.length });
  res.json(r);
});
// Saves the categories the person accepted. Reports already run keep their numbers; re-running a scenario picks up the change.
app.patch("/api/documents/:id/categories", (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  const ch = req.body?.changes;
  if (!Array.isArray(ch) || !ch.length || ch.length > 500) fail(400, "Choose at least one row.");
  for (const x of ch) if (!Number.isInteger(x?.id) || typeof x.category !== "string" || !/^[a-z0-9_]{1,40}$/.test(x.category)) fail(400, "Each row needs a category of letters, numbers and underscores.");
  tx(() => { for (const x of ch) if (!run("UPDATE transactions SET category=? WHERE id=? AND document_id=?", x.category, x.id, Number(req.params.id)).changes) fail(400, "A row is not in this file."); });
  audit(c, req.user.id, "transactions.categorise", { document: Number(req.params.id), rows: ch.length });
  res.json({ ok: true });
});
app.post("/api/cases/:cid/ai-events", async (req: Req, res) => {
  need(req, cid(req), true);
  const r = await suggestEvents(cid(req));
  if (r.finished) audit(cid(req), req.user.id, "ai.suggest_events", { suggested: r.events.length });
  res.json(r);
});
app.post("/api/cases/:cid/events", (req: Req, res) => {
  need(req, cid(req), true);
  const ev = req.body?.events;
  if (!Array.isArray(ev) || !ev.length || ev.length > 50) fail(400, "Choose at least one event.");
  for (const e of ev) {
    if (typeof e?.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) fail(400, "Each event needs a date (YYYY-MM-DD).");
    if (typeof e.title !== "string" || !e.title.trim()) fail(400, "Each event needs a title.");
    text(e.title, 300, "Event"); text(e.quote, 5000, "Quote");
    if (e.document_id != null && caseOf.document(e.document_id) !== cid(req)) fail(400, "Each event must come from a document in this case.");
  }
  tx(() => { for (const e of ev) run("INSERT INTO events (case_id, event_date, title, document_id, page, quote, created_by) VALUES (?,?,?,?,?,?,?)", cid(req), e.date, e.title.trim(), e.document_id ?? null, Number.isInteger(e.page) ? e.page : null, e.quote ?? null, req.user.id); });
  audit(cid(req), req.user.id, "event.create", { count: ev.length });
  res.json({ ok: true });
});
app.post("/api/cases/:cid/ai-pack-check", async (req: Req, res) => {
  need(req, cid(req));
  const r = await checkPack(cid(req));
  audit(cid(req), req.user.id, "ai.pack_check", { findings: r.findings.length });
  res.json(r);
});
app.post("/api/claims/:id/ai-arguments", async (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  const r = await suggestArguments(Number(req.params.id));
  audit(c, req.user.id, "ai.suggest_arguments", { claim: Number(req.params.id) });
  res.json(r);
});
app.post("/api/cases/:cid/ai-exec-summary", async (req: Req, res) => {
  need(req, cid(req), true);
  const r = await draftExecSummary(cid(req), get("SELECT title, description, outcome_sought FROM cases WHERE id=?", cid(req)));
  audit(cid(req), req.user.id, "ai.exec_summary");
  res.json(r);
});
app.post("/api/cases/:cid/ask", async (req: Req, res) => {
  need(req, cid(req));
  const q = req.body?.question;
  if (typeof q !== "string" || !q.trim()) fail(400, "Type a question.");
  text(q, 1000, "Question");
  // Earlier turns of the chat, so a follow-up like "and when was that?" makes sense. Only the last few, and checked like any input.
  const h = req.body?.history ?? [];
  if (!Array.isArray(h) || h.length > 6) fail(400, "The conversation is too long to send; start a new one.");
  const history = h.map((t: any) => {
    if (typeof t?.q !== "string" || typeof t?.a !== "string") fail(400, "The conversation could not be read; start a new one.");
    text(t.q, 1000, "Question"); text(t.a, 4000, "Answer");
    return { q: t.q, a: t.a };
  });
  if (!askQuotaLeft(req.user.id)) fail(429, "You have asked a lot of questions in a short time. Wait a few minutes and try again.");
  if (looksLikeInjection(q) || history.some((t: { q: string; a: string }) => looksLikeInjection(t.q))) {
    audit(cid(req), req.user.id, "ai.ask_blocked", { reason: "instructions" });
    return res.json({ engine: "guard", scope: "off_topic", answer: OFF_TOPIC, sources: [] });
  }
  const r = await askCase(cid(req), get("SELECT title, description FROM cases WHERE id=?", cid(req)), q.trim(), history);
  audit(cid(req), req.user.id, "ai.ask", { scope: r.scope, sources: r.sources.length });
  res.json(r);
});

/* ------------------------------------------------------------------ evidence register */

function nextRef(caseId: number) {
  const n = all("SELECT ref FROM evidence WHERE case_id=?", caseId).reduce((m, r) => Math.max(m, Number(r.ref.split("-")[1])), 0);
  return `EV-${String(n + 1).padStart(3, "0")}`;
}
const RELATIONS = ["supports", "contradicts", "context"] as const;
function addLinks(caseId: number, evId: number, links: any[] = []) {
  if (!Array.isArray(links)) fail(400, "Claim links must be a list.");
  idsInCase("claims", links.map((l) => l?.claim_id), caseId, "Linked claims");
  for (const l of links) {
    if (typeof l.point !== "string" || !l.point.trim()) fail(400, "Each claim link needs a claim and the specific point it addresses.");
    if (!RELATIONS.includes(l.relation)) fail(400, "Relation must be supports, contradicts or context.");
    text(l.point, 5000, "Point");
    run("INSERT INTO evidence_links (evidence_id, claim_id, point, relation) VALUES (?,?,?,?)", evId, l.claim_id, l.point.trim(), l.relation);
  }
}

/* Important passages: one click, no form. They never reach claims or packs. */
const MAX_HIGHLIGHTS = 1000;
/** The page and the exact text at start..end, or a 400 when the request does not match the stored text. */
function passageAt(pages: any[], b: any) {
  const page = pages.find((p: any) => p.n === Number(b.page));
  if (!page) fail(400, "Page not found");
  const start = Number(b.start), end = Number(b.end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || !(end > start)) fail(400, "Select some text first.");
  if (end - start > 20_000) fail(400, "Mark a shorter passage (up to 20,000 characters).");
  const extract = page.text.slice(start, end);
  if (typeof b.extract !== "string" || extract !== b.extract || !extract.trim()) fail(400, "Selected text does not match the stored document text at that location.");
  return { page: page.n, start, end, extract };
}
/** A stable negative number for an area, so an area mark fits the highlights' unique (page, start, end) key. */
const areaKey = (r: Region) => -1 - (Array.from(JSON.stringify(r)).reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 1);
app.post("/api/documents/:id/highlights", (req: Req, res) => {
  const d = get("SELECT id, case_id, kind, pages FROM documents WHERE id=? AND deleted_at IS NULL", req.params.id);
  if (!d) fail(404, "Not found");
  need(req, d.case_id, true);
  if (req.body?.region) {
    const a = areaOf(d, req.body), k = areaKey(a.region);
    const same = get(`SELECT id FROM highlights WHERE document_id=? AND page=? AND start=? AND "end"=?`, d.id, a.page, k, k);
    if (same) { res.json({ id: same.id, page: a.page, region: a.region }); return; }
    if ((get("SELECT COUNT(*) n FROM highlights WHERE document_id=?", d.id)?.n ?? 0) >= MAX_HIGHLIGHTS) fail(400, `A document can have up to ${MAX_HIGHLIGHTS} important marks.`);
    const r = run(`INSERT INTO highlights (case_id, document_id, page, start, "end", extract, region, created_by) VALUES (?,?,?,?,?,?,?,?)`, d.case_id, d.id, a.page, k, k, "", JSON.stringify(a.region), req.user.id);
    audit(d.case_id, req.user.id, "highlight.create", { id: r.id, document_id: d.id, page: a.page, area: true });
    res.json({ id: r.id, page: a.page, region: a.region });
    return;
  }
  if (d.kind === "image" || d.kind === "csv") fail(400, "Only text can be marked as important.");
  const p = passageAt(J(d.pages, []), req.body);
  const same = get(`SELECT id FROM highlights WHERE document_id=? AND page=? AND start=? AND "end"=?`, d.id, p.page, p.start, p.end);
  if (same) { res.json({ id: same.id, ...p }); return; }
  if ((get("SELECT COUNT(*) n FROM highlights WHERE document_id=?", d.id)?.n ?? 0) >= MAX_HIGHLIGHTS) fail(400, `A document can have up to ${MAX_HIGHLIGHTS} important passages.`);
  const r = run(`INSERT INTO highlights (case_id, document_id, page, start, "end", extract, created_by) VALUES (?,?,?,?,?,?,?)`, d.case_id, d.id, p.page, p.start, p.end, p.extract, req.user.id);
  audit(d.case_id, req.user.id, "highlight.create", { id: r.id, document_id: d.id, page: p.page });
  res.json({ id: r.id, ...p });
});
app.delete("/api/highlights/:id", (req: Req, res) => {
  const caseId = caseOf.highlight(req.params.id);
  need(req, caseId, true);
  const h = get("SELECT id, document_id, page FROM highlights WHERE id=?", req.params.id);
  run("DELETE FROM highlights WHERE id=?", h.id);
  audit(caseId, req.user.id, "highlight.delete", { id: h.id, document_id: h.document_id, page: h.page });
  res.json({ ok: true });
});

app.get("/api/cases/:cid/evidence", (req: Req, res) => {
  need(req, cid(req));
  const q = req.query as Record<string, string>;
  let ids = all("SELECT id FROM evidence WHERE case_id=? AND deleted_at IS NULL ORDER BY id", cid(req)).map((r) => r.id);
  if (q.claim) { const s = new Set(all("SELECT evidence_id FROM evidence_links WHERE claim_id=?", q.claim).map((r) => r.evidence_id)); ids = ids.filter((i) => s.has(i)); }
  let rows = ids.map((i) => evidenceView(i)!);
  if (q.library) rows = rows.filter((e) => (e.source?.type === "report" ? "financial" : e.source?.library) === q.library || e.source?.also_library === q.library);
  if (q.q) { const s = q.q.toLowerCase(); rows = rows.filter((e) => `${e.ref} ${e.extract} ${e.explanation} ${e.citation} ${e.location.ocr ?? ""}`.toLowerCase().includes(s)); }
  res.json(rows);
});

app.post("/api/cases/:cid/evidence", (req: Req, res) => {
  need(req, cid(req), true);
  const b = req.body;
  const id = tx(() => {
    let kind = "passage", extract = String(b.extract || ""), location: any = {}, docId = null, repId = null;
    if (b.document_id) {
      const d = get("SELECT * FROM documents WHERE id=? AND deleted_at IS NULL", b.document_id);
      if (!d || d.case_id !== cid(req)) fail(400, "Document not in this case");
      docId = d.id;
      const pages = J(d.pages, []);
      if (b.region) {
        // An area of a page image: the cut-out is the evidence; text read from it (OCR) is only a caption.
        const a = areaOf(d, b), whole = a.region.x === 0 && a.region.y === 0 && a.region.w === 1 && a.region.h === 1;
        kind = "image";
        const where = d.kind === "pdf" ? `page ${a.page}` : whole ? "whole image" : "area of the image";
        location = { page: a.page, region: a.region, label: d.kind === "pdf" ? `area of page ${a.page}` : where };
        if (b.ocr != null) { const o = text(b.ocr, 4000, "OCR text")!.trim(); if (o) location.ocr = o; }
        extract = d.kind === "pdf" ? `Image of an area of page ${a.page}` : whole ? "Image: the whole file" : "Image of an area of the file";
      } else if (d.kind === "image") { kind = "image"; location = { label: b.label || "Whole image" }; extract = extract || b.label || d.title; }
      else if (b.row) {
        kind = "transaction";
        const t = get("SELECT * FROM transactions WHERE document_id=? AND row_no=?", d.id, b.row);
        if (!t) fail(400, "Row not found");
        location = { row: t.row_no, label: `Row ${t.row_no}` };
        extract = extract || `${t.tx_date} | ${t.reference} | ${t.description} | ${t.category} | ${t.amount.toFixed(2)}`;
      } else {
        const pi = pages.findIndex((p: any) => p.n === Number(b.page));
        if (pi < 0) fail(400, "Page not found");
        const page = pages[pi];
        const start = Number(b.start), end = Number(b.end);
        if (!(end > start) || page.text.slice(start, end) !== extract) fail(400, "Selected text does not match the stored document text at that location.");
        location = { page: page.n, page_label: page.label, start, end, message_id: page.meta?.message_id ?? undefined };
        if (d.library === "contracts" || d.library === "legal") location.clause = b.clause || clauseAt(pages, pi, start) || undefined;
        if (d.kind === "pdf") location.label = `${location.clause ? `cl. ${location.clause}, ` : ""}page ${page.n}`;
        else if (d.kind === "email") location.label = `${d.sender} ${d.doc_date ?? ""}, ${page.label.toLowerCase()}`;
        else location.label = page.label;
      }
    } else if (b.report_id) {
      const r = reportView(b.report_id);
      if (!r || r.case_id !== cid(req) || caseOf.report(r.id) !== cid(req)) fail(400, "Report not in this case");
      repId = r.id;
      const s = r.snapshot;
      if (b.scope === "result") {
        const l = s.calculation.find((x: any) => x.key === b.key) || fail(400, "Unknown calculation line");
        kind = "figure"; location = { scope: "result", key: l.key, label: `line "${l.key}"` };
        extract = extract || `${l.label}: ${l.value.toFixed(2)} (${l.formula})`;
      } else if (b.scope === "table") {
        kind = "table"; location = { scope: "table", table: b.table || "calculation", label: `${b.table || "calculation"} table` };
        extract = extract || s.calculation.map((l: any) => `${l.label}: ${l.value.toFixed(2)}`).join("\n");
      } else {
        kind = "report"; location = { scope: "report", label: "whole report" };
        extract = extract || `${s.scenario.name}, period ${s.period.from} to ${s.period.to}: result ${s.result.toFixed(2)}`;
      }
    } else fail(400, "Evidence needs a source document or report");
    const ref = nextRef(cid(req));
    const r = run("INSERT INTO evidence (case_id, ref, kind, document_id, report_id, extract, location, explanation, created_by) VALUES (?,?,?,?,?,?,?,?,?)",
      cid(req), ref, kind, docId, repId, extract, JSON.stringify(location), b.explanation ?? null, req.user.id);
    addLinks(cid(req), r.id, b.links ?? []);
    // Made from an important passage: the passage becomes this evidence item, so the blue mark goes.
    if (b.highlight_id != null) {
      const h = get("SELECT id FROM highlights WHERE id=? AND document_id=?", b.highlight_id, docId);
      if (!h) fail(400, "That important passage is not in this document.");
      run("DELETE FROM highlights WHERE id=?", h.id);
    }
    if (docId) run("UPDATE documents SET review_status=CASE WHEN review_status='unreviewed' THEN 'in_review' ELSE review_status END WHERE id=?", docId);
    return r.id;
  });
  audit(cid(req), req.user.id, "evidence.create", { id, ...(b.highlight_id != null ? { from_highlight: Number(b.highlight_id) } : {}) });
  res.json(evidenceView(id));
});
app.get("/api/evidence/:id", (req: Req, res) => { need(req, caseOf.evidence(req.params.id)); res.json(evidenceView(Number(req.params.id))); });
app.patch("/api/evidence/:id", (req: Req, res) => {
  const c = caseOf.evidence(req.params.id); need(req, c, true);
  const id = Number(req.params.id), e = get("SELECT * FROM evidence WHERE id=?", id);
  const explanation = "explanation" in req.body ? text(req.body.explanation, 20_000, "Explanation") : e.explanation;
  let fix = "extract_fix" in req.body ? text(req.body.extract_fix, 20_000, "Corrected text")?.trim() || null : e.extract_fix;
  if (!("explanation" in req.body || "extract_fix" in req.body) || explanation === undefined || fix === undefined) fail(400, "Send the explanation or the corrected text to save.");
  if (fix !== e.extract_fix) {
    const v = evidenceView(id)!;
    if (!v.from_ocr) fail(400, "Only text read from a scanned page or an image can be corrected. Other quotes stay exactly as in the document.");
    if (fix === (v.ocr_original ?? (v.location.region ? v.location.ocr : v.extract))) fix = null;
  }
  // updated_at tells the pack check that approved evidence changed, so saving the same words must not move it.
  if (run("UPDATE evidence SET explanation=?, extract_fix=?, updated_at=datetime('now') WHERE id=? AND (explanation IS NOT ? OR extract_fix IS NOT ?)", explanation, fix, id, explanation, fix).changes)
    audit(c, req.user.id, "evidence.update", { id, ref: e.ref, ...(fix !== e.extract_fix ? { ocr_text: fix ? "corrected" : "back to the original" } : {}) });
  res.json(evidenceView(id));
});
app.post("/api/evidence/:id/links", (req: Req, res) => {
  const c = caseOf.evidence(req.params.id); need(req, c, true);
  if (caseOf.claim(req.body.claim_id) !== c) fail(400, "Claim not in this case");
  addLinks(c, Number(req.params.id), [req.body]);
  audit(c, req.user.id, "evidence.link", { id: Number(req.params.id), claim: Number(req.body.claim_id) });
  res.json(evidenceView(Number(req.params.id)));
});
app.patch("/api/links/:id", (req: Req, res) => {
  const c = caseOf.link(req.params.id); need(req, c, true);
  const l = get("SELECT * FROM evidence_links WHERE id=?", req.params.id);
  const point = text(req.body.point, 5000, "Point")?.trim() ?? l.point, relation = oneOf(req.body.relation, RELATIONS, "Relation") ?? l.relation;
  if (!point) fail(400, "Say which point this evidence addresses.");
  if (run("UPDATE evidence_links SET point=?, relation=? WHERE id=? AND (point IS NOT ? OR relation IS NOT ?)", point, relation, l.id, point, relation).changes)
    audit(c, req.user.id, "evidence.link_update", { id: l.evidence_id, claim: l.claim_id, relation, was: l.relation });
  res.json({ ok: true });
});
app.delete("/api/links/:id", (req: Req, res) => {
  const c = caseOf.link(req.params.id); need(req, c, true);
  const l = get("SELECT * FROM evidence_links WHERE id=?", req.params.id);
  run("DELETE FROM evidence_links WHERE id=?", l.id);
  // The link itself is gone, so the log keeps what it said.
  audit(c, req.user.id, "evidence.unlink", { id: l.evidence_id, claim: l.claim_id, relation: l.relation, point: l.point });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ strategy & ideas */

const NOTE_TYPES = ["argument", "counterargument", "question", "note"] as const, NOTE_STATUS = ["working", "approved", "set_aside"] as const;
function checkNote(b: any, caseId: number) {
  text(b.title, 500, "Title"); text(b.body, 100_000, "Note");
  oneOf(b.note_type, NOTE_TYPES, "Note type"); oneOf(b.status, NOTE_STATUS, "Status");
  idsInCase("claims", b.claim_ids, caseId, "Linked claims"); idsInCase("evidence", b.evidence_ids, caseId, "Linked evidence");
}
const setNoteTags = (id: number, b: any) => {
  if (b.claim_ids) { run("DELETE FROM note_claims WHERE note_id=?", id); for (const c of b.claim_ids) run("INSERT INTO note_claims VALUES (?,?)", id, c); }
  if (b.evidence_ids) { run("DELETE FROM note_evidence WHERE note_id=?", id); for (const e of b.evidence_ids) run("INSERT INTO note_evidence VALUES (?,?)", id, e); }
};
app.get("/api/cases/:cid/notes", (req: Req, res) => {
  need(req, cid(req));
  const q = req.query as Record<string, string>;
  let rows = all("SELECT id FROM notes WHERE case_id=? AND deleted_at IS NULL ORDER BY updated_at DESC", cid(req)).map((r) => noteView(r.id)!);
  if (q.claim) rows = rows.filter((n) => n.whole_dispute || n.claims.some((c: any) => c.id === Number(q.claim)));
  if (q.status) rows = rows.filter((n) => n.status === q.status);
  res.json(rows);
});
app.post("/api/cases/:cid/notes", (req: Req, res) => {
  need(req, cid(req), true);
  const b = req.body;
  if (typeof b.title !== "string" || !b.title.trim()) fail(400, "Give the note a title.");
  checkNote(b, cid(req));
  const id = tx(() => {
    const r = run("INSERT INTO notes (case_id, title, body, note_type, status, whole_dispute, created_by) VALUES (?,?,?,?,?,?,?)",
      cid(req), b.title, b.body ?? "", b.note_type ?? "argument", b.status ?? "working", b.whole_dispute ? 1 : 0, req.user.id);
    setNoteTags(r.id, b);
    return r.id;
  });
  audit(cid(req), req.user.id, "note.create", { note: id });
  res.json(noteView(id));
});
app.patch("/api/notes/:id", (req: Req, res) => {
  need(req, caseOf.note(req.params.id), true);
  const n = get("SELECT * FROM notes WHERE id=?", req.params.id), b = req.body;
  checkNote(b, n.case_id);
  if (b.title !== undefined && !String(b.title ?? "").trim()) fail(400, "Give the note a title.");
  if (b.seen !== undefined && b.seen !== n.version_no) fail(409, `Someone else saved version ${n.version_no} of this note after you opened it, so your changes were not saved over theirs. Copy anything you want to keep, reload the page and add it again.`);
  tx(() => {
    run("UPDATE notes SET title=?, body=?, note_type=?, status=?, whole_dispute=?, version_no=version_no+1, updated_at=datetime('now') WHERE id=?",
      b.title ?? n.title, b.body ?? n.body, b.note_type ?? n.note_type, b.status ?? n.status, b.whole_dispute != null ? (b.whole_dispute ? 1 : 0) : n.whole_dispute, n.id);
    setNoteTags(n.id, b);
  });
  audit(n.case_id, req.user.id, "note.update", { note: n.id });
  res.json(noteView(n.id));
});
/* ------------------------------------------------------------------ Trash: delete, list, restore (rules in trash.ts) */
const idOf = (req: Req) => Number(req.params.id);
app.delete("/api/documents/:id", (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  res.json(trashDocument(c, idOf(req), req.user.id));
});
app.delete("/api/evidence/:id", (req: Req, res) => {
  const c = caseOf.evidence(req.params.id); need(req, c, true);
  trashEvidence(c, idOf(req), req.user.id); res.json({ ok: true });
});
app.delete("/api/claims/:id", (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  trashClaim(c, idOf(req), req.user.id); res.json({ ok: true });
});
app.delete("/api/scenarios/:id", (req: Req, res) => {
  const c = caseOf.scenario(req.params.id); need(req, c, true);
  res.json(trashScenario(c, idOf(req), req.user.id));
});
for (const kind of ["note", "event"] as const) app.delete(`/api/${kind}s/:id`, (req: Req, res) => {
  const c = caseOf[kind](req.params.id); need(req, c, true);
  trashSimple(kind, c, idOf(req), req.user.id); res.json({ ok: true });
});
app.delete("/api/cases/:cid", (req: Req, res) => {
  need(req, cid(req), true, true);
  trashCase(cid(req), req.user.id); res.json({ ok: true });
});
app.get("/api/cases/:cid/trash", (req: Req, res) => {
  need(req, cid(req));
  res.json(listTrash(cid(req)));
});
// Deleted cases, for their owners only: the case itself can no longer be opened.
app.get("/api/trash/cases", (req: Req, res) => {
  res.json(all(`SELECT t.id, t.label, t.deleted_at, u.name deleted_by FROM trash t JOIN case_members m ON m.case_id=t.case_id AND m.user_id=? AND m.role='owner'
    LEFT JOIN users u ON u.id=t.deleted_by WHERE t.kind='case' ORDER BY t.id DESC`, req.user.id));
});
app.post("/api/trash/:id/restore", (req: Req, res) => {
  const t = trashCaseOf(idOf(req));
  if (!t) fail(404, "That item is no longer in the Trash.");
  if (t.kind === "case") { if (roleIn(t.case_id, req.user.id) !== "owner") fail(403, "Only a case owner can restore a case."); }
  else need(req, t.case_id, true);
  const r = restore(idOf(req), req.user.id);
  startOcr();   // a restored PDF may still have scanned pages waiting to be read
  res.json(r);
});
// Delete forever is for case owners only: it removes stored files and cannot be undone.
app.delete("/api/trash/:id", async (req: Req, res) => {
  const t = trashCaseOf(idOf(req));
  if (!t) fail(404, "That item is no longer in the Trash.");
  if (t.kind !== "case") need(req, t.case_id, true);
  if (roleIn(t.case_id, req.user.id) !== "owner") fail(403, "Only a case owner can delete items forever.");
  await purge(idOf(req), req.user.id);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ financial */

app.get("/api/cases/:cid/financial", (req: Req, res) => {
  need(req, cid(req));
  res.json({
    transactions: all(`SELECT t.*, d.title doc_title, d.version_label FROM transactions t JOIN documents d ON d.id=t.document_id WHERE t.case_id=? AND t.document_id IN (${LEDGER_DOCS}) ORDER BY tx_date, row_no`, cid(req)),
    categories: all(`SELECT category, COUNT(*) n, SUM(amount) total FROM transactions WHERE case_id=? AND document_id IN (${LEDGER_DOCS}) GROUP BY category`, cid(req)),
    scenarios: all("SELECT * FROM scenarios WHERE case_id=? AND deleted_at IS NULL ORDER BY id", cid(req)).map((s) => ({
      ...s, config: J(s.config),
      reports: all("SELECT id, ref, version_no, result, created_at FROM reports WHERE scenario_id=? ORDER BY version_no DESC", s.id),
    })),
  });
});
app.post("/api/cases/:cid/scenarios", (req: Req, res) => {
  need(req, cid(req), true);
  if (typeof req.body.name !== "string" || !req.body.name.trim()) fail(400, "Give the scenario a name.");
  text(req.body.name, 300, "Name"); text(req.body.description, 5000, "Description");
  checkScenario(req.body.config, cid(req));
  const r = run("INSERT INTO scenarios (case_id, name, description, config) VALUES (?,?,?,?)", cid(req), req.body.name.trim(), req.body.description ?? "", JSON.stringify(req.body.config));
  audit(cid(req), req.user.id, "scenario.create", { scenario: r.id });
  res.json({ id: r.id });
});
app.patch("/api/scenarios/:id", (req: Req, res) => {
  need(req, caseOf.scenario(req.params.id), true);
  const s = get("SELECT * FROM scenarios WHERE id=?", req.params.id);
  text(req.body.name, 300, "Name"); text(req.body.description, 5000, "Description");
  if (req.body.name !== undefined && !String(req.body.name).trim()) fail(400, "Give the scenario a name.");
  if (req.body.config !== undefined) checkScenario(req.body.config, s.case_id);
  audit(s.case_id, req.user.id, "scenario.update", { scenario: s.id });
  run("UPDATE scenarios SET name=?, description=?, config=? WHERE id=?", req.body.name ?? s.name, req.body.description ?? s.description, req.body.config ? JSON.stringify(req.body.config) : s.config, s.id);
  res.json({ ok: true });
});
app.post("/api/scenarios/:id/run", (req: Req, res) => {
  const c = caseOf.scenario(req.params.id); need(req, c, true);
  const r = runScenario(Number(req.params.id), req.user.id);
  audit(c, req.user.id, "report.run", r);
  res.json(r);
});
app.get("/api/reports/:id", (req: Req, res) => {
  need(req, caseOf.report(req.params.id));
  const r = reportView(Number(req.params.id))!;
  const evidence = all("SELECT id FROM evidence WHERE report_id=? AND deleted_at IS NULL", r.id).map((x) => evidenceView(x.id));
  res.json({ ...r, evidence });
});

/* ------------------------------------------------------------------ claims & AI drafting */

/** Refuses to write over changes the person has not seen: `seen` is the updated_at of the claim they started from. */
function claimNotMoved(c: any, seen: unknown, caseId: number) {
  if (seen === undefined || seen === c.updated_at) return;
  const by = get("SELECT u.name FROM audit a JOIN users u ON u.id=a.user_id WHERE a.case_id=? AND json_valid(a.detail) AND json_extract(a.detail, '$.claim')=? ORDER BY a.id DESC LIMIT 1", caseId, c.id)?.name ?? "Someone";
  fail(409, `${by} changed ${c.ref} after you opened it, so your changes were not saved over theirs. Copy anything you want to keep, reload the page and add it again.`);
}

app.get("/api/cases/:cid/claims", (req: Req, res) => {
  need(req, cid(req));
  res.json(all(`SELECT c.*, (SELECT COUNT(*) FROM evidence_links l JOIN evidence e ON e.id=l.evidence_id WHERE l.claim_id=c.id AND e.deleted_at IS NULL) links,
     EXISTS (SELECT 1 FROM ai_runs r WHERE r.claim_id=c.id AND r.stage='summarise') summarised,
     (SELECT MAX(version_no) FROM claim_versions v WHERE v.claim_id=c.id) approved_version FROM claims c WHERE case_id=? AND c.deleted_at IS NULL ORDER BY sort_order, id`, cid(req)));
});
// AI proposes claims from the case documents. Nothing is created: the user picks which ones to add.
app.post("/api/cases/:cid/suggest-claims", async (req: Req, res) => {
  need(req, cid(req), true);
  const kase = get("SELECT title, description FROM cases WHERE id=?", cid(req));
  const existing = all("SELECT ref, title FROM claims WHERE case_id=? AND deleted_at IS NULL", cid(req)).map((c) => `${c.ref} ${c.title}`);
  const r = await suggestClaims(cid(req), kase, existing);
  audit(cid(req), req.user.id, "ai.suggest_claims", { engine: r.engine, documents: r.documents, suggested: r.claims.length });
  res.json(r);
});
app.post("/api/cases/:cid/claims", (req: Req, res) => {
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
app.get("/api/claims/:id", (req: Req, res) => {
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
app.patch("/api/claims/:id", (req: Req, res) => {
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
app.post("/api/claims/:id/use-latest-report", (req: Req, res) => {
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

app.post("/api/claims/:id/summarise", async (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  if (!gatherClaimInputs(Number(req.params.id)).evidence.length) fail(409, "Link at least one evidence item to this claim before summarising.");
  const r = await summarise(Number(req.params.id));
  const row = run("INSERT INTO ai_runs (claim_id, stage, inputs, output, engine, created_by) VALUES (?,?,?,?,?,?)", req.params.id, "summarise", JSON.stringify(r.inputs), JSON.stringify(r.output), r.engine, req.user.id);
  audit(c, req.user.id, "ai.summarise", { claim: req.params.id, engine: r.engine });
  res.json({ id: row.id, ...r });
});

app.post("/api/claims/:id/confirm", (req: Req, res) => {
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

app.post("/api/claims/:id/draft", async (req: Req, res) => {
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

app.post("/api/claims/:id/approve", (req: Req, res) => {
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

/* ------------------------------------------------------------------ dispute packs */

app.get("/api/cases/:cid/packs", (req: Req, res) => {
  need(req, cid(req));
  res.json(all("SELECT p.id, p.version_no, p.title, p.issued_at, u.name issued_by FROM packs p LEFT JOIN users u ON u.id=p.issued_by WHERE case_id=? ORDER BY version_no DESC", cid(req)));
});
/** What must be fixed before a pack can be issued, and what is worth knowing first. */
app.get("/api/cases/:cid/pack-check", (req: Req, res) => { need(req, cid(req)); res.json(packCheck(cid(req))); });
app.post("/api/cases/:cid/packs", async (req: Req, res) => {
  need(req, cid(req), true);
  const r = await issuePack(cid(req), req.user.id);
  audit(cid(req), req.user.id, "pack.issue", r);
  res.json(r);
});
app.get("/api/packs/:id/manifest", (req: Req, res) => {
  need(req, caseOf.pack(req.params.id));
  res.json(J(get("SELECT manifest FROM packs WHERE id=?", req.params.id).manifest));
});
app.get("/api/packs/:id/:fmt", async (req: Req, res) => {
  need(req, caseOf.pack(req.params.id));
  const p = get("SELECT * FROM packs WHERE id=?", req.params.id);
  const pdf = req.params.fmt === "pdf";
  const f = pdf ? p.pdf_path : p.docx_path;
  res.setHeader("Content-Type", pdf ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  res.setHeader("Content-Disposition", `attachment; filename="${displayName(f)}"`);
  await sendBlob(res, f);
});

app.get("/api/cases/:cid/audit", (req: Req, res) => {
  need(req, cid(req));
  res.json(all("SELECT a.*, CASE WHEN a.user_id IS NULL THEN 'The app' ELSE u.name END AS name FROM audit a LEFT JOIN users u ON u.id=a.user_id WHERE case_id=? ORDER BY a.id DESC LIMIT 200", cid(req)));
});

/* ------------------------------------------------------------------ errors and static client */

app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found")));
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err instanceof HttpError ? err.status
    : err instanceof multer.MulterError ? (err.code === "LIMIT_FILE_SIZE" ? 413 : 400)
    : /constraint failed/i.test(String(err.message)) && /sqlite/i.test(String(err.code)) ? 400
    // A list or object where one value belongs: SQLite refuses to store it.
    : /cannot be bound to SQLite|Unknown named parameter/i.test(String(err.message)) ? 400
    : err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  // Internal errors (SQL, file system...) are logged, never sent to the browser.
  if (status === 400 && /constraint failed|cannot be bound|Unknown named parameter/i.test(String(err.message)) && !(err instanceof HttpError)) return res.status(400).json({ error: "One of the values is not allowed. Check the form and try again." });
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "A file is larger than 50 MB. Split it or save a smaller copy, then try again." });
  const known = err instanceof HttpError || err instanceof multer.MulterError || (status < 500 && err.expose);
  res.status(status).json({ error: known ? err.message : "Something went wrong on the server. Try again, and tell an administrator if it keeps happening.", code: err instanceof HttpError ? err.code : undefined });
});

const dist = path.resolve(here, "../dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get("/{*any}", (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

export { app };
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // Log and keep serving on a stray promise rejection; crash (and let the supervisor restart) on anything worse.
  process.on("unhandledRejection", (e) => console.error("unhandled rejection", e));
  try { tx(resumeOcr); } catch (e) { console.error("queueing OCR failed", e); }
  try { tx(applyForwards); tx(cleanForwardParties); } catch (e) { console.error("reading forwarded emails failed", e); }
  // Files imported before sizes were kept: fill in the size of each one found on this machine.
  try { tx(() => { for (const r of all("SELECT id, file_path FROM documents WHERE size IS NULL AND file_path IS NOT NULL")) { const n = sizeOnDisk(r.file_path); if (n !== null) run("UPDATE documents SET size=? WHERE id=?", n, r.id); } }); } catch (e) { console.error("reading file sizes failed", e); }
  const port = Number(process.env.PORT || 3001);
  app.listen(port, () => console.log(`Dispute platform API on http://localhost:${port} (AI: ${aiEnabled() ? MODEL : "offline template"})`));
}
void db;
