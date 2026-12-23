// The libraries: import, unpack, open, areas of a page, and finding passages.
import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { all, get, run, tx, audit, J } from "../db.ts";
import { ingestFiles, pdfText, tableLike, LIBRARY_TYPES, mimeFor, type Library, type Upload, type Skipped } from "../ingest.ts";
import { unzip, looksLikeZip } from "../unzip.ts";
import { officePages } from "../office.ts";
import { ocrAvailable, queueReadAgain, startOcr } from "../ocr.ts";
import { thumbFile, areaFile, areaText, pageTurn, pageWords, pageShapes } from "../thumbs.ts";
import type { Region } from "../png.ts";
import { findPassages, caseDocs } from "../assist.ts";
import { evidenceView } from "../ai.ts";
import { sendBlob, displayName, localPath } from "../storage.ts";
import { fail } from "../errors.ts";
import { text, oneOf } from "../validate.ts";
import { type Req, need, caseOf, cid } from "../http.ts";

export const routes = express.Router();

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

routes.get("/api/cases/:cid/documents", (req: Req, res) => {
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
routes.post("/api/cases/:cid/documents", mayUpload, upload.array("files"), async (req: Req, res) => {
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
routes.post("/api/documents/:id/unpack", async (req: Req, res) => {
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
routes.post("/api/documents/:id/suggest", async (req: Req, res) => {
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
routes.post("/api/claims/:id/find-evidence", async (req: Req, res) => {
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
routes.get("/api/documents/:id", async (req: Req, res) => {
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
routes.get("/api/documents/:id/file", async (req: Req, res) => {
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
routes.post("/api/documents/:id/ocr-again", async (req: Req, res) => {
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
routes.get("/api/documents/:id/thumbs/:n", async (req: Req, res) => {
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
export function areaOf(d: any, b: any): { page: number; region: Region } {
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
routes.get("/api/documents/:id/area", async (req: Req, res) => {
  const d = get("SELECT id, case_id, kind, file_path, pages FROM documents WHERE id=? AND deleted_at IS NULL", req.params.id);
  if (!d) fail(404, "Not found");
  need(req, d.case_id);
  const file = await areaPng(d, req.query);
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.type("png").sendFile(file);
});
// How far a PDF page's image is turned to stand upright (from the OCR orientation check), so areas are drawn on it.
routes.get("/api/documents/:id/turn", async (req: Req, res) => {
  const d = get("SELECT id, case_id, kind, file_path, pages FROM documents WHERE id=? AND deleted_at IS NULL", req.params.id);
  if (!d) fail(404, "Not found");
  need(req, d.case_id);
  const n = Number(req.query.page);
  if (!Number.isInteger(n) || !(d.kind === "image" ? n === 1 : J(d.pages, []).some((p: any) => p.n === n))) fail(400, "Page not found");
  res.json({ turn: d.file_path ? await pageTurn(d.id, d.file_path, d.kind, n, true) : 0 });
});
// The text layer of a PDF page shown as its image: each word's box on the upright image, tied to the page text.
routes.get("/api/documents/:id/words", async (req: Req, res) => {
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
routes.post("/api/documents/:id/area-text", async (req: Req, res) => {
  const d = get("SELECT id, case_id, kind, file_path, pages FROM documents WHERE id=? AND deleted_at IS NULL", req.params.id);
  if (!d) fail(404, "Not found");
  need(req, d.case_id, true);
  res.json({ text: await areaText(await areaPng(d, req.body ?? {})) });
});

routes.patch("/api/documents/:id", (req: Req, res) => {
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
