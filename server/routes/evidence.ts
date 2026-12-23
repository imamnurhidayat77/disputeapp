// The evidence register, links to claims, and important passages.
import express from "express";
import { all, get, run, tx, audit, J } from "../db.ts";
import { clauseAt } from "../ingest.ts";
import type { Region } from "../png.ts";
import { evidenceView, reportView } from "../ai.ts";
import { fail } from "../errors.ts";
import { text, oneOf, idsInCase } from "../validate.ts";
import { type Req, need, caseOf, cid } from "../http.ts";
import { areaOf } from "./documents.ts";

export const routes = express.Router();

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
routes.post("/api/documents/:id/highlights", (req: Req, res) => {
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
routes.delete("/api/highlights/:id", (req: Req, res) => {
  const caseId = caseOf.highlight(req.params.id);
  need(req, caseId, true);
  const h = get("SELECT id, document_id, page FROM highlights WHERE id=?", req.params.id);
  run("DELETE FROM highlights WHERE id=?", h.id);
  audit(caseId, req.user.id, "highlight.delete", { id: h.id, document_id: h.document_id, page: h.page });
  res.json({ ok: true });
});

routes.get("/api/cases/:cid/evidence", (req: Req, res) => {
  need(req, cid(req));
  const q = req.query as Record<string, string>;
  let ids = all("SELECT id FROM evidence WHERE case_id=? AND deleted_at IS NULL ORDER BY id", cid(req)).map((r) => r.id);
  if (q.claim) { const s = new Set(all("SELECT evidence_id FROM evidence_links WHERE claim_id=?", q.claim).map((r) => r.evidence_id)); ids = ids.filter((i) => s.has(i)); }
  let rows = ids.map((i) => evidenceView(i)!);
  if (q.library) rows = rows.filter((e) => (e.source?.type === "report" ? "financial" : e.source?.library) === q.library || e.source?.also_library === q.library);
  if (q.q) { const s = q.q.toLowerCase(); rows = rows.filter((e) => `${e.ref} ${e.extract} ${e.explanation} ${e.citation} ${e.location.ocr ?? ""}`.toLowerCase().includes(s)); }
  res.json(rows);
});

routes.post("/api/cases/:cid/evidence", (req: Req, res) => {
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
routes.get("/api/evidence/:id", (req: Req, res) => { need(req, caseOf.evidence(req.params.id)); res.json(evidenceView(Number(req.params.id))); });
routes.patch("/api/evidence/:id", (req: Req, res) => {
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
routes.post("/api/evidence/:id/links", (req: Req, res) => {
  const c = caseOf.evidence(req.params.id); need(req, c, true);
  if (caseOf.claim(req.body.claim_id) !== c) fail(400, "Claim not in this case");
  addLinks(c, Number(req.params.id), [req.body]);
  audit(c, req.user.id, "evidence.link", { id: Number(req.params.id), claim: Number(req.body.claim_id) });
  res.json(evidenceView(Number(req.params.id)));
});
routes.patch("/api/links/:id", (req: Req, res) => {
  const c = caseOf.link(req.params.id); need(req, c, true);
  const l = get("SELECT * FROM evidence_links WHERE id=?", req.params.id);
  const point = text(req.body.point, 5000, "Point")?.trim() ?? l.point, relation = oneOf(req.body.relation, RELATIONS, "Relation") ?? l.relation;
  if (!point) fail(400, "Say which point this evidence addresses.");
  if (run("UPDATE evidence_links SET point=?, relation=? WHERE id=? AND (point IS NOT ? OR relation IS NOT ?)", point, relation, l.id, point, relation).changes)
    audit(c, req.user.id, "evidence.link_update", { id: l.evidence_id, claim: l.claim_id, relation, was: l.relation });
  res.json({ ok: true });
});
routes.delete("/api/links/:id", (req: Req, res) => {
  const c = caseOf.link(req.params.id); need(req, c, true);
  const l = get("SELECT * FROM evidence_links WHERE id=?", req.params.id);
  run("DELETE FROM evidence_links WHERE id=?", l.id);
  // The link itself is gone, so the log keeps what it said.
  audit(c, req.user.id, "evidence.unlink", { id: l.evidence_id, claim: l.claim_id, relation: l.relation, point: l.point });
  res.json({ ok: true });
});
