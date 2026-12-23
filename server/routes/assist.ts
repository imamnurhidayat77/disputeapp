// Optional AI helpers. They only propose; people save.
import express from "express";
import { all, get, run, tx, audit, J } from "../db.ts";
import { suggestLibraries, documentDetails, documentSummary, suggestNotes, suggestCategories, suggestEvents, checkPack, askCase, draftExecSummary, OFF_TOPIC } from "../assist.ts";
import { looksLikeInjection, askQuotaLeft } from "../guard.ts";
import { suggestArguments } from "../ai.ts";
import { fail } from "../errors.ts";
import { text } from "../validate.ts";
import { type Req, need, caseOf, cid } from "../http.ts";

export const routes = express.Router();

// Show in library: a suggested second library for each document (just imported, unpacked, or one asked about).
// An email stands for its attachments; a zip attached to an email stays under it. Nothing is saved here.
routes.post("/api/cases/:cid/library-suggestions", async (req: Req, res) => {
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

routes.post("/api/documents/:id/ai-details", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  const d = get("SELECT title, library, kind, pages, forwarded FROM documents WHERE id=?", req.params.id);
  const r = await documentDetails(c, { ...d, pages: J(d.pages, []), forwarded: d.forwarded ? J(d.forwarded, null) : null });
  audit(c, req.user.id, "ai.document_details", { document: Number(req.params.id) });
  res.json(r);
});
// A summary only shows; nothing is saved, so readers may ask for one too.
routes.post("/api/documents/:id/ai-summary", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c);
  const d = get("SELECT title, library, pages FROM documents WHERE id=?", req.params.id);
  const r = await documentSummary(c, { ...d, pages: J(d.pages, []) });
  audit(c, req.user.id, "ai.document_summary", { document: Number(req.params.id), points: r.points.length });
  res.json(r);
});
routes.post("/api/cases/:cid/ai-notes", async (req: Req, res) => {
  need(req, cid(req), true);
  const r = await suggestNotes(cid(req), get("SELECT title, description FROM cases WHERE id=?", cid(req)));
  audit(cid(req), req.user.id, "ai.suggest_notes", { suggested: r.notes.length });
  res.json(r);
});
routes.post("/api/documents/:id/ai-categories", async (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  const r = await suggestCategories(c, Number(req.params.id));
  audit(c, req.user.id, "ai.suggest_categories", { document: Number(req.params.id), suggested: r.rows.length });
  res.json(r);
});
// Saves the categories the person accepted. Reports already run keep their numbers; re-running a scenario picks up the change.
routes.patch("/api/documents/:id/categories", (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  const ch = req.body?.changes;
  if (!Array.isArray(ch) || !ch.length || ch.length > 500) fail(400, "Choose at least one row.");
  for (const x of ch) if (!Number.isInteger(x?.id) || typeof x.category !== "string" || !/^[a-z0-9_]{1,40}$/.test(x.category)) fail(400, "Each row needs a category of letters, numbers and underscores.");
  tx(() => { for (const x of ch) if (!run("UPDATE transactions SET category=? WHERE id=? AND document_id=?", x.category, x.id, Number(req.params.id)).changes) fail(400, "A row is not in this file."); });
  audit(c, req.user.id, "transactions.categorise", { document: Number(req.params.id), rows: ch.length });
  res.json({ ok: true });
});
routes.post("/api/cases/:cid/ai-events", async (req: Req, res) => {
  need(req, cid(req), true);
  const r = await suggestEvents(cid(req));
  if (r.finished) audit(cid(req), req.user.id, "ai.suggest_events", { suggested: r.events.length });
  res.json(r);
});
routes.post("/api/cases/:cid/events", (req: Req, res) => {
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
routes.post("/api/cases/:cid/ai-pack-check", async (req: Req, res) => {
  need(req, cid(req));
  const r = await checkPack(cid(req));
  audit(cid(req), req.user.id, "ai.pack_check", { findings: r.findings.length });
  res.json(r);
});
routes.post("/api/claims/:id/ai-arguments", async (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  const r = await suggestArguments(Number(req.params.id));
  audit(c, req.user.id, "ai.suggest_arguments", { claim: Number(req.params.id) });
  res.json(r);
});
routes.post("/api/cases/:cid/ai-exec-summary", async (req: Req, res) => {
  need(req, cid(req), true);
  const r = await draftExecSummary(cid(req), get("SELECT title, description, outcome_sought FROM cases WHERE id=?", cid(req)));
  audit(cid(req), req.user.id, "ai.exec_summary");
  res.json(r);
});
routes.post("/api/cases/:cid/ask", async (req: Req, res) => {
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
