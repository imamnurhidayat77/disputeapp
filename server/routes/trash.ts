// Trash: delete, list, restore, delete forever (rules in trash.ts).
import express from "express";
import { all } from "../db.ts";
import { startOcr } from "../ocr.ts";
import { trashDocument, trashEvidence, trashClaim, trashScenario, trashSimple, trashCase, listTrash, restore, purge, trashCaseOf } from "../trash.ts";
import { fail } from "../errors.ts";
import { type Req, need, caseOf, cid, idOf, roleIn } from "../http.ts";

export const routes = express.Router();

routes.delete("/api/documents/:id", (req: Req, res) => {
  const c = caseOf.document(req.params.id); need(req, c, true);
  res.json(trashDocument(c, idOf(req), req.user.id));
});
routes.delete("/api/evidence/:id", (req: Req, res) => {
  const c = caseOf.evidence(req.params.id); need(req, c, true);
  trashEvidence(c, idOf(req), req.user.id); res.json({ ok: true });
});
routes.delete("/api/claims/:id", (req: Req, res) => {
  const c = caseOf.claim(req.params.id); need(req, c, true);
  trashClaim(c, idOf(req), req.user.id); res.json({ ok: true });
});
routes.delete("/api/scenarios/:id", (req: Req, res) => {
  const c = caseOf.scenario(req.params.id); need(req, c, true);
  res.json(trashScenario(c, idOf(req), req.user.id));
});
for (const kind of ["note", "event"] as const) routes.delete(`/api/${kind}s/:id`, (req: Req, res) => {
  const c = caseOf[kind](req.params.id); need(req, c, true);
  trashSimple(kind, c, idOf(req), req.user.id); res.json({ ok: true });
});
routes.delete("/api/cases/:cid", (req: Req, res) => {
  need(req, cid(req), true, true);
  trashCase(cid(req), req.user.id); res.json({ ok: true });
});
routes.get("/api/cases/:cid/trash", (req: Req, res) => {
  need(req, cid(req));
  res.json(listTrash(cid(req)));
});
// Deleted cases, for their owners only: the case itself can no longer be opened.
routes.get("/api/trash/cases", (req: Req, res) => {
  res.json(all(`SELECT t.id, t.label, t.deleted_at, u.name deleted_by FROM trash t JOIN case_members m ON m.case_id=t.case_id AND m.user_id=? AND m.role='owner'
    LEFT JOIN users u ON u.id=t.deleted_by WHERE t.kind='case' ORDER BY t.id DESC`, req.user.id));
});
routes.post("/api/trash/:id/restore", (req: Req, res) => {
  const t = trashCaseOf(idOf(req));
  if (!t) fail(404, "That item is no longer in the Trash.");
  if (t.kind === "case") { if (roleIn(t.case_id, req.user.id) !== "owner") fail(403, "Only a case owner can restore a case."); }
  else need(req, t.case_id, true);
  const r = restore(idOf(req), req.user.id);
  startOcr();   // a restored PDF may still have scanned pages waiting to be read
  res.json(r);
});
// Delete forever is for case owners only: it removes stored files and cannot be undone.
routes.delete("/api/trash/:id", async (req: Req, res) => {
  const t = trashCaseOf(idOf(req));
  if (!t) fail(404, "That item is no longer in the Trash.");
  if (t.kind !== "case") need(req, t.case_id, true);
  if (roleIn(t.case_id, req.user.id) !== "owner") fail(403, "Only a case owner can delete items forever.");
  await purge(idOf(req), req.user.id);
  res.json({ ok: true });
});
