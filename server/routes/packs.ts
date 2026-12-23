// Dispute packs and the audit log.
import express from "express";
import { all, get, audit, J } from "../db.ts";
import { issuePack, packCheck } from "../pack.ts";
import { sendBlob, displayName } from "../storage.ts";
import { type Req, need, caseOf, cid } from "../http.ts";

export const routes = express.Router();

routes.get("/api/cases/:cid/packs", (req: Req, res) => {
  need(req, cid(req));
  res.json(all("SELECT p.id, p.version_no, p.title, p.issued_at, u.name issued_by FROM packs p LEFT JOIN users u ON u.id=p.issued_by WHERE case_id=? ORDER BY version_no DESC", cid(req)));
});
/** What must be fixed before a pack can be issued, and what is worth knowing first. */
routes.get("/api/cases/:cid/pack-check", (req: Req, res) => { need(req, cid(req)); res.json(packCheck(cid(req))); });
routes.post("/api/cases/:cid/packs", async (req: Req, res) => {
  need(req, cid(req), true);
  const r = await issuePack(cid(req), req.user.id);
  audit(cid(req), req.user.id, "pack.issue", r);
  res.json(r);
});
routes.get("/api/packs/:id/manifest", (req: Req, res) => {
  need(req, caseOf.pack(req.params.id));
  res.json(J(get("SELECT manifest FROM packs WHERE id=?", req.params.id).manifest));
});
routes.get("/api/packs/:id/:fmt", async (req: Req, res) => {
  need(req, caseOf.pack(req.params.id));
  const p = get("SELECT * FROM packs WHERE id=?", req.params.id);
  const pdf = req.params.fmt === "pdf";
  const f = pdf ? p.pdf_path : p.docx_path;
  res.setHeader("Content-Type", pdf ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  res.setHeader("Content-Disposition", `attachment; filename="${displayName(f)}"`);
  await sendBlob(res, f);
});

routes.get("/api/cases/:cid/audit", (req: Req, res) => {
  need(req, cid(req));
  res.json(all("SELECT a.*, CASE WHEN a.user_id IS NULL THEN 'The app' ELSE u.name END AS name FROM audit a LEFT JOIN users u ON u.id=a.user_id WHERE case_id=? ORDER BY a.id DESC LIMIT 200", cid(req)));
});
