// Strategy and ideas.
import express from "express";
import { all, get, run, tx, audit } from "../db.ts";
import { noteView } from "../ai.ts";
import { fail } from "../errors.ts";
import { text, oneOf, idsInCase } from "../validate.ts";
import { type Req, need, caseOf, cid } from "../http.ts";

export const routes = express.Router();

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
routes.get("/api/cases/:cid/notes", (req: Req, res) => {
  need(req, cid(req));
  const q = req.query as Record<string, string>;
  let rows = all("SELECT id FROM notes WHERE case_id=? AND deleted_at IS NULL ORDER BY updated_at DESC", cid(req)).map((r) => noteView(r.id)!);
  if (q.claim) rows = rows.filter((n) => n.whole_dispute || n.claims.some((c: any) => c.id === Number(q.claim)));
  if (q.status) rows = rows.filter((n) => n.status === q.status);
  res.json(rows);
});
routes.post("/api/cases/:cid/notes", (req: Req, res) => {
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
routes.patch("/api/notes/:id", (req: Req, res) => {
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
