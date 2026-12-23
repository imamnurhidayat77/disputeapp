// The ledger, financial scenarios and reports.
import express from "express";
import { all, get, run, audit, J } from "../db.ts";
import { runScenario, checkScenario, LEDGER_DOCS } from "../finance.ts";
import { evidenceView, reportView } from "../ai.ts";
import { fail } from "../errors.ts";
import { text } from "../validate.ts";
import { type Req, need, caseOf, cid } from "../http.ts";

export const routes = express.Router();

routes.get("/api/cases/:cid/financial", (req: Req, res) => {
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
routes.post("/api/cases/:cid/scenarios", (req: Req, res) => {
  need(req, cid(req), true);
  if (typeof req.body.name !== "string" || !req.body.name.trim()) fail(400, "Give the scenario a name.");
  text(req.body.name, 300, "Name"); text(req.body.description, 5000, "Description");
  checkScenario(req.body.config, cid(req));
  const r = run("INSERT INTO scenarios (case_id, name, description, config) VALUES (?,?,?,?)", cid(req), req.body.name.trim(), req.body.description ?? "", JSON.stringify(req.body.config));
  audit(cid(req), req.user.id, "scenario.create", { scenario: r.id });
  res.json({ id: r.id });
});
routes.patch("/api/scenarios/:id", (req: Req, res) => {
  need(req, caseOf.scenario(req.params.id), true);
  const s = get("SELECT * FROM scenarios WHERE id=?", req.params.id);
  text(req.body.name, 300, "Name"); text(req.body.description, 5000, "Description");
  if (req.body.name !== undefined && !String(req.body.name).trim()) fail(400, "Give the scenario a name.");
  if (req.body.config !== undefined) checkScenario(req.body.config, s.case_id);
  audit(s.case_id, req.user.id, "scenario.update", { scenario: s.id });
  run("UPDATE scenarios SET name=?, description=?, config=? WHERE id=?", req.body.name ?? s.name, req.body.description ?? s.description, req.body.config ? JSON.stringify(req.body.config) : s.config, s.id);
  res.json({ ok: true });
});
routes.post("/api/scenarios/:id/run", (req: Req, res) => {
  const c = caseOf.scenario(req.params.id); need(req, c, true);
  const r = runScenario(Number(req.params.id), req.user.id);
  audit(c, req.user.id, "report.run", r);
  res.json(r);
});
routes.get("/api/reports/:id", (req: Req, res) => {
  need(req, caseOf.report(req.params.id));
  const r = reportView(Number(req.params.id))!;
  const evidence = all("SELECT id FROM evidence WHERE report_id=? AND deleted_at IS NULL", r.id).map((x) => evidenceView(x.id));
  res.json({ ...r, evidence });
});
