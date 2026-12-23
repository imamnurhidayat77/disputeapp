// What every group of routes needs: who is asking, and whether they may read or change this case.
import express from "express";
import { get } from "./db.ts";
import { fail } from "./errors.ts";

export type Req = express.Request & { user?: any };
export const clientIp = (req: express.Request) => req.ip || req.socket.remoteAddress || "?";

export const needAdmin = (req: Req) => { if (!req.user.is_admin) fail(403, "Only an administrator can do this."); };

export function roleIn(caseId: number, userId: number): string | null {
  return get("SELECT role FROM case_members WHERE case_id=? AND user_id=?", caseId, userId)?.role ?? null;
}
export function need(req: Req, caseId: number, write = false, owner = false) {
  if (!caseId) fail(404, "Not found");
  const r = roleIn(caseId, req.user.id);
  if (!r) fail(403, "You do not have access to this case.");
  if (get("SELECT deleted_at FROM cases WHERE id=?", caseId)?.deleted_at) fail(404, "This case is in the Trash. Its owner can restore it from the Cases page.");
  if (owner && r !== "owner") fail(403, "Only a case owner can do this.");
  if (write && r === "viewer") fail(403, "Your role on this case is read-only.");
  return r;
}
export const caseOf = {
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
export const cid = (req: Req) => Number(req.params.cid);

export const idOf = (req: Req) => Number(req.params.id);
