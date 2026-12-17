import "./pdftools.ts";
import { HttpError } from "./errors.ts";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, AlignmentType,
  Bookmark, InternalHyperlink, PageBreak, ImageRun, Footer, PageNumber, ShadingType,
} from "docx";
import { all, get, run, J } from "./db.ts";
import { saveBlob, localPath } from "./storage.ts";
import { evidenceView, reportView } from "./ai.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const money = (n: number | null | undefined) => (n == null ? "" : `$${Number(n).toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const anchor = (ref: string) => "x_" + ref.replace(/[^A-Za-z0-9]/g, "_");

/* ------------------------------------------------------------------ pack model */

export function buildPackModel(caseId: number, versionNo: number) {
  const kase = get("SELECT * FROM cases WHERE id=?", caseId);
  const claims = all("SELECT * FROM claims WHERE case_id=? AND status='approved' ORDER BY sort_order, id", caseId).map((c) => {
    const v = get("SELECT * FROM claim_versions WHERE claim_id=? ORDER BY version_no DESC LIMIT 1", c.id);
    return { ...c, version: v, content: J(v.content), inputs: J(v.inputs) };
  });
  if (!claims.length) throw new HttpError(409, "No approved claims to include. Approve at least one claim first.");

  // evidence cited: attached evidence of each approved claim + refs cited in the text
  const evRefs = new Set<string>();
  const repRefs = new Set<string>();
  for (const c of claims) {
    for (const a of c.content.attached_evidence || []) evRefs.add(a.ref);
    for (const m of `${c.content.summary}\n${c.content.detail}\n${c.content.amount_basis}`.matchAll(/\[([^\]]+)\]/g))
      for (const part of m[1].split(/[;,]/)) {
        const r = part.trim().split(":")[0].trim();
        if (/^EV-\d+$/.test(r)) evRefs.add(r);
        if (/^FR-\d+ v\d+$/.test(r)) repRefs.add(r);
      }
    if (c.content.amount_report_ref) repRefs.add(c.content.amount_report_ref);
  }
  const evidence = [...evRefs].sort().map((ref) => {
    const row = get("SELECT id FROM evidence WHERE case_id=? AND ref=?", caseId, ref);
    return row ? evidenceView(row.id)! : null;
  }).filter(Boolean) as any[];
  for (const e of evidence) if (e.source?.type === "report") repRefs.add(e.source.ref);
  const reports = [...repRefs].sort().map((ref) => {
    const row = get("SELECT id FROM reports WHERE case_id=? AND ref=?", caseId, ref);
    return row ? reportView(row.id)! : null;
  }).filter(Boolean) as any[];

  // claim schedule: alternatives and overlaps are shown but not added to the overall total
  let total = 0;
  const schedule = claims.map((c) => {
    const amount = c.content.amount;
    const additive = c.relation_type === "independent" && amount != null;
    if (additive) total += amount;
    const rel = c.relation_claim_id ? get("SELECT ref FROM claims WHERE id=?", c.relation_claim_id)?.ref : null;
    return {
      ref: c.ref, title: c.title, amount, status: c.content.amount_status, remedy: c.content.remedy_text,
      relation: c.relation_type === "independent" ? "Independent" : `${c.relation_type === "alternative" ? "Alternative to" : "Overlaps with"} ${rel ?? "another claim"}${c.relation_note ? ` (${c.relation_note})` : ""}`,
      contribution: additive ? amount : 0, source: c.content.amount_report_ref ? `${c.content.amount_report_ref}: ${c.content.amount_result_key || "result"}` : "",
      version_no: c.version.version_no,
    };
  });

  const exhibits = evidence.map((e, i) => ({ no: `Exhibit ${i + 1}`, ...e }));
  const docs = new Map<number, any>();
  for (const e of evidence) if (e.document_id) docs.set(e.document_id, get("SELECT id, title, version_label, sha256, file_path, kind FROM documents WHERE id=?", e.document_id));
  const manifest = {
    case: { id: kase.id, title: kase.title, reference: kase.reference },
    pack_version: versionNo, generated_at: new Date().toISOString(),
    executive_summary: kase.exec_summary ? "edited for the pack" : "case description",
    claims: claims.map((c) => ({ ref: c.ref, claim_version: c.version.version_no, approved_at: c.version.approved_at, inputs: c.inputs })),
    evidence: evidence.map((e) => ({ ref: e.ref, fingerprint: e.fingerprint, citation: e.citation, document_id: e.document_id, report_id: e.report_id, location: e.location })),
    reports: reports.map((r) => ({ ref: r.ref, id: r.id, result: r.result, created_at: r.created_at })),
    documents: [...docs.values()].map((d) => ({ id: d.id, title: d.title, version: d.version_label, sha256: d.sha256 })),
  };
  return { kase, parties: J(kase.parties, []), claims, schedule, total, evidence, exhibits, reports, docs, manifest };
}
type Model = ReturnType<typeof buildPackModel>;

/** Render the cited PDF page to PNG for the exhibit (where the source is a PDF). */
function pageImage(e: any, docs: Map<number, any>): Buffer | null {
  const d = e.document_id && docs.get(e.document_id);
  if (!d?.local || !e.location.page) return null;
  try {
    const out = path.join(os.tmpdir(), `pg_${crypto.randomBytes(4).toString("hex")}`);
    execFileSync("pdftoppm", ["-png", "-r", "70", "-f", String(e.location.page), "-l", String(e.location.page), "-singlefile", d.local, out]);
    const b = fs.readFileSync(out + ".png");
    fs.unlinkSync(out + ".png");
    return b;
  } catch { return null; }
}

/* ------------------------------------------------------------------ Word */

function citedRuns(text: string, knownRefs: Set<string>): (TextRun | InternalHyperlink)[] {
  const out: (TextRun | InternalHyperlink)[] = [];
  let last = 0;
  for (const m of text.matchAll(/\[([^\]]+)\]/g)) {
    if (m.index! > last) out.push(new TextRun(text.slice(last, m.index)));
    const inner = m[1];
    if (/^GAP:/i.test(inner)) out.push(new TextRun({ text: m[0], highlight: "yellow" }));
    else {
      out.push(new TextRun("["));
      inner.split(/(;|,)/).forEach((part) => {
        const ref = part.trim().split(":")[0].trim();
        if (knownRefs.has(ref)) out.push(new InternalHyperlink({ anchor: anchor(ref), children: [new TextRun({ text: part, style: "Hyperlink" })] }));
        else out.push(new TextRun(part));
      });
      out.push(new TextRun("]"));
    }
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(new TextRun(text.slice(last)));
  return out;
}
const paras = (text: string, refs: Set<string>) => (text || "").split(/\n{2,}|\n/).filter((t) => t.trim()).map((t) => new Paragraph({ children: citedRuns(t, refs), spacing: { after: 120 } }));
const cell = (t: string | (TextRun | InternalHyperlink)[], opts: { bold?: boolean; shade?: boolean; w?: number } = {}) =>
  new TableCell({
    width: opts.w ? { size: opts.w, type: WidthType.PERCENTAGE } : undefined,
    shading: opts.shade ? { type: ShadingType.CLEAR, fill: "E7ECF3", color: "auto" } : undefined,
    children: [new Paragraph({ children: typeof t === "string" ? [new TextRun({ text: t, bold: opts.bold, size: 18 })] : t })],
  });
const table = (head: string[], rows: (string | (TextRun | InternalHyperlink)[])[][], widths?: number[]) =>
  new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [new TableRow({ tableHeader: true, children: head.map((h, i) => cell(h, { bold: true, shade: true, w: widths?.[i] })) }), ...rows.map((r) => new TableRow({ children: r.map((c, i) => cell(c, { w: widths?.[i] })) }))],
  });
const H = (t: string, level: any, bookmark?: string) => new Paragraph({ heading: level, children: bookmark ? [new Bookmark({ id: bookmark, children: [new TextRun(t)] })] : [new TextRun(t)] });
const link = (ref: string, text = ref) => new InternalHyperlink({ anchor: anchor(ref), children: [new TextRun({ text, style: "Hyperlink", size: 18 })] });

export async function renderDocx(m: Model, versionNo: number, file: string) {
  const refs = new Set([...m.evidence.map((e) => e.ref), ...m.reports.map((r) => r.ref)]);
  const date = new Date().toISOString().slice(0, 10);
  const body: any[] = [];

  // 1. Cover and executive summary
  body.push(new Paragraph({ spacing: { before: 2400 }, alignment: AlignmentType.CENTER, children: [new TextRun({ text: "DISPUTE PACK", bold: true, size: 28, color: "1F3A5F" })] }));
  body.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 200 }, children: [new TextRun({ text: m.kase.title, bold: true, size: 40 })] }));
  if (m.kase.reference) body.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `Reference: ${m.kase.reference}`, size: 24 })] }));
  body.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400 }, children: [new TextRun({ text: "Parties", bold: true })] }));
  for (const p of m.parties) body.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun(`${p.name} (${p.role})`)] }));
  body.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400 }, children: [new TextRun({ text: `Pack version ${versionNo} | Issued ${date}`, color: "555555" })] }));
  body.push(new Paragraph({ children: [new PageBreak()] }));
  body.push(H("1. Executive Summary", HeadingLevel.HEADING_1));
  if (m.kase.exec_summary || m.kase.description) body.push(...paras(m.kase.exec_summary || m.kase.description, refs));
  body.push(new Paragraph({ spacing: { before: 120, after: 120 }, children: [new TextRun({ text: "Approved claims: ", bold: true }), new TextRun(m.claims.map((c) => `${c.ref} ${c.title}`).join("; "))] }));
  for (const c of m.claims) body.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: `${c.ref} ${c.title}: `, bold: true }), ...citedRuns(c.content.summary.split(/\n/)[0], refs)] }));
  body.push(new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: "Overall outcome sought: ", bold: true }), new TextRun(`${m.kase.outcome_sought || ""} Total amount claimed (excluding overlapping and alternative claims): ${money(m.total)}.`)] }));

  // 2. Claim schedule
  body.push(new Paragraph({ children: [new PageBreak()] }));
  body.push(H("2. Claim Schedule", HeadingLevel.HEADING_1));
  body.push(table(["Claim", "Description", "Amount / remedy", "Status", "Relationship", "Contribution to total", "Calculation source"],
    [...m.schedule.map((s) => [s.ref, s.title, s.amount != null ? money(s.amount) : s.remedy || "", s.status, s.relation, money(s.contribution), s.source ? [link(s.source.split(":")[0], s.source)] : ""]),
     ["", "Total", "", "", "", money(m.total), ""]], [8, 22, 14, 10, 18, 12, 16]));
  body.push(new Paragraph({ spacing: { before: 120 }, children: [new TextRun({ text: "Alternative and overlapping claims are listed for completeness and are not added to the total.", italics: true, size: 18 })] }));

  // 3. Detailed claims
  body.push(new Paragraph({ children: [new PageBreak()] }));
  body.push(H("3. Detailed Claims", HeadingLevel.HEADING_1));
  for (const c of m.claims) {
    const k = c.content;
    body.push(H(`${c.ref} ${c.title}`, HeadingLevel.HEADING_2));
    body.push(new Paragraph({ children: [new TextRun({ text: `Approved claim version ${c.version.version_no}, ${c.version.approved_at.slice(0, 10)}`, italics: true, size: 18, color: "555555" })] }));
    body.push(H("Claim Amount", HeadingLevel.HEADING_3));
    body.push(new Paragraph({ children: [new TextRun({ text: "Amount sought: ", bold: true }), new TextRun(k.amount != null ? `${money(k.amount)} (${k.amount_status})` : "Non-financial")] }));
    if (k.remedy_text) body.push(new Paragraph({ children: [new TextRun({ text: "Outcome sought: ", bold: true }), new TextRun(k.remedy_text)] }));
    if (k.amount_basis) body.push(new Paragraph({ children: [new TextRun({ text: "How calculated: ", bold: true }), ...citedRuns(k.amount_basis, refs)] }));
    if (c.relation_type !== "independent") body.push(new Paragraph({ children: [new TextRun({ text: "Relationship: ", bold: true }), new TextRun(m.schedule.find((s) => s.ref === c.ref)!.relation)] }));
    body.push(H("Summary", HeadingLevel.HEADING_3));
    body.push(...paras(k.summary, refs));
    body.push(H("Detail", HeadingLevel.HEADING_3));
    body.push(...paras(k.detail, refs));
    body.push(H("Attached Evidence", HeadingLevel.HEADING_3));
    body.push(table(["Ref", "Point addressed", "Relation", "Source and location"],
      (k.attached_evidence || []).map((a: any) => {
        const e = m.evidence.find((x) => x.ref === a.ref);
        return [[link(a.ref)], a.point, a.relation, e ? e.citation.replace(/^EV-\d+: /, "") : "not found"];
      }), [10, 40, 12, 38]));
  }

  // 4. Evidence index and exhibits
  body.push(new Paragraph({ children: [new PageBreak()] }));
  body.push(H("4. Evidence Index", HeadingLevel.HEADING_1));
  body.push(table(["Ref", "Exhibit", "Source document / report and version", "Location", "Cited in"],
    m.exhibits.map((e) => [[link(e.ref)], e.no, e.source?.type === "report" ? `Report ${e.source.ref} (${e.source.scenario})` : `${e.source?.title} (${e.source?.version_label})`, locText(e), m.claims.filter((c) => JSON.stringify(c.content).includes(e.ref)).map((c) => c.ref).join(", ")]),
    [10, 10, 40, 25, 15]));
  if (m.reports.length) {
    body.push(H("Financial reports relied on", HeadingLevel.HEADING_2));
    for (const r of m.reports) {
      const s = r.snapshot;
      body.push(H(`${r.ref}: ${s.scenario.name}`, HeadingLevel.HEADING_3, anchor(r.ref)));
      body.push(new Paragraph({ children: [new TextRun({ text: `Generated ${s.generated_at.slice(0, 10)} | Period ${s.period.from} to ${s.period.to} | Sources: ${s.sources.map((x: any) => `${x.title} (${x.version})`).join("; ")}`, size: 18 })] }));
      if (s.assumptions?.length) body.push(new Paragraph({ children: [new TextRun({ text: "Assumptions: ", bold: true, size: 18 }), new TextRun({ text: s.assumptions.join("; "), size: 18 })] }));
      body.push(table(["Line", "Item", "Calculation", "Basis", "Amount"], s.calculation.map((l: any) => [l.key, l.label, l.formula + (l.rows.length ? ` (source rows ${l.rows.join(", ")})` : ""), l.basis, money(l.value)]), [12, 22, 36, 18, 12]));
    }
  }
  body.push(new Paragraph({ children: [new PageBreak()] }));
  body.push(H("Exhibits", HeadingLevel.HEADING_1));
  for (const e of m.exhibits) {
    body.push(H(`${e.no}: ${e.ref}`, HeadingLevel.HEADING_2, anchor(e.ref)));
    body.push(new Paragraph({ children: [new TextRun({ text: e.citation, italics: true, size: 18 })] }));
    if (e.explanation) body.push(new Paragraph({ children: [new TextRun({ text: "What it shows: ", bold: true }), new TextRun(e.explanation)] }));
    body.push(new Paragraph({ indent: { left: 400 }, border: { left: { style: "single", size: 12, color: "1F3A5F", space: 8 } }, children: [new TextRun({ text: e.extract.replace(/\s+/g, " "), italics: true })] }));
    const img = pageImage(e, m.docs);
    if (img) {
      body.push(new Paragraph({ children: [new TextRun({ text: `Source page ${e.location.page} of ${e.source.title} (${e.source.version_label}):`, size: 18 })] }));
      body.push(new Paragraph({ children: [new ImageRun({ type: "png", data: img, transformation: { width: 300, height: 424 } })] }));
    }
  }

  // Traceability appendix
  body.push(new Paragraph({ children: [new PageBreak()] }));
  body.push(H("Appendix: Traceability", HeadingLevel.HEADING_1));
  body.push(table(["Item", "Version / fingerprint"], [
    ...m.manifest.claims.map((c: any) => [`Claim ${c.ref}`, `claim version ${c.claim_version}, approved ${c.approved_at}`]),
    ...m.manifest.documents.map((d: any) => [`Document: ${d.title}`, `${d.version}, sha256 ${String(d.sha256).slice(0, 16)}…`]),
    ...m.manifest.reports.map((r: any) => [`Report ${r.ref}`, `result ${money(r.result)}, generated ${r.created_at}`]),
    ...m.manifest.evidence.map((e: any) => [`Evidence ${e.ref}`, `fingerprint ${e.fingerprint}`]),
  ], [45, 55]));

  const doc = new Document({
    creator: "Dispute Evidence and Claim Platform", title: `${m.kase.title} dispute pack v${versionNo}`,
    styles: { default: { document: { run: { font: "Calibri", size: 21 } } } },
    features: { updateFields: false },
    sections: [{
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `${m.kase.title} | Dispute pack v${versionNo} | Page `, size: 16 }), new TextRun({ children: [PageNumber.CURRENT], size: 16 })] })] }) },
      children: body,
    }],
  });
  fs.writeFileSync(file, await Packer.toBuffer(doc));
}

function locText(e: any) {
  const l = e.location || {};
  if (e.source?.type === "report") return l.label || "Whole report";
  return [l.clause ? `cl. ${l.clause}` : "", e.source?.kind === "pdf" && l.page ? `page ${l.page}` : "", e.source?.kind === "email" ? (l.page_label || "message") : "", l.row ? `row ${l.row}` : "", l.start != null ? `chars ${l.start}–${l.end}` : ""].filter(Boolean).join(", ");
}

/* ------------------------------------------------------------------ PDF */

export async function renderPdf(m: Model, versionNo: number, file: string) {
  const doc = new PDFDocument({ size: "A4", margins: { top: 60, bottom: 60, left: 60, right: 60 }, bufferPages: true, info: { Title: `${m.kase.title} dispute pack v${versionNo}` } });
  const out = fs.createWriteStream(file);
  doc.pipe(out);
  doc.registerFont("R", path.join(here, "fonts/DejaVuSans.ttf"));
  doc.registerFont("B", path.join(here, "fonts/DejaVuSans-Bold.ttf"));
  const refs = new Set([...m.evidence.map((e) => e.ref), ...m.reports.map((r) => r.ref)]);
  const W = doc.page.width - 120;
  const date = new Date().toISOString().slice(0, 10);
  const h1 = (t: string) => { doc.moveDown(0.5).font("B").fontSize(16).fillColor("#1F3A5F").text(t).moveDown(0.4).fillColor("black"); };
  const h2 = (t: string, dest?: string) => { if (doc.y > doc.page.height - 140) doc.addPage(); doc.moveDown(0.6).font("B").fontSize(13).fillColor("#1F3A5F").text(t, { destination: dest }).moveDown(0.2).fillColor("black"); };
  const h3 = (t: string) => { doc.moveDown(0.4).font("B").fontSize(11).text(t).moveDown(0.15); };
  const cited = (text: string, size = 10) => {
    for (const para of (text || "").split(/\n+/).filter((t) => t.trim())) {
      const pieces: { t: string; ref?: string; gap?: boolean }[] = [];
      let last = 0;
      for (const mm of para.matchAll(/\[([^\]]+)\]/g)) {
        if (mm.index! > last) pieces.push({ t: para.slice(last, mm.index) });
        if (/^GAP:/i.test(mm[1])) pieces.push({ t: mm[0], gap: true });
        else {
          pieces.push({ t: "[" });
          for (const part of mm[1].split(/(;|,)/)) {
            const r = part.trim().split(":")[0].trim();
            pieces.push(refs.has(r) ? { t: part, ref: r } : { t: part });
          }
          pieces.push({ t: "]" });
        }
        last = mm.index! + mm[0].length;
      }
      if (last < para.length) pieces.push({ t: para.slice(last) });
      doc.font("R").fontSize(size);
      pieces.forEach((p, i) => {
        doc.fillColor(p.ref ? "#1a56b0" : p.gap ? "#a15c00" : "black").text(p.t, { continued: i < pieces.length - 1, goTo: p.ref ? anchor(p.ref) : undefined, underline: !!p.ref, width: W });
      });
      doc.fillColor("black").moveDown(0.4);
    }
  };
  const tbl = (head: string[], rows: { t: string; ref?: string }[][], widths: number[]) => {
    const cols = widths.map((w) => (w / 100) * W);
    const drawRow = (cells: { t: string; ref?: string }[], bold: boolean) => {
      doc.font(bold ? "B" : "R").fontSize(8);
      const hgt = Math.max(...cells.map((c, i) => doc.heightOfString(c.t || " ", { width: cols[i] - 6 }))) + 6;
      if (doc.y + hgt > doc.page.height - 60) doc.addPage();
      const y = doc.y;
      let x = 60;
      if (bold) doc.rect(60, y, W, hgt).fill("#E7ECF3").fillColor("black");
      cells.forEach((c, i) => {
        doc.fillColor(c.ref ? "#1a56b0" : "black").text(c.t || "", x + 3, y + 3, { width: cols[i] - 6, goTo: c.ref ? anchor(c.ref) : undefined, underline: !!c.ref });
        x += cols[i];
      });
      doc.fillColor("black").rect(60, y, W, hgt).lineWidth(0.4).strokeColor("#9aa7b8").stroke();
      doc.x = 60; doc.y = y + hgt;
    };
    drawRow(head.map((t) => ({ t })), true);
    rows.forEach((r) => drawRow(r, false));
    doc.moveDown(0.5);
  };

  // cover
  doc.font("B").fontSize(14).fillColor("#1F3A5F").text("DISPUTE PACK", 60, 220, { align: "center", width: W });
  doc.moveDown(0.5).fontSize(24).fillColor("black").text(m.kase.title, { align: "center", width: W });
  if (m.kase.reference) doc.font("R").fontSize(12).text(`Reference: ${m.kase.reference}`, { align: "center", width: W });
  doc.moveDown(1.5).font("B").fontSize(12).text("Parties", { align: "center", width: W }).font("R");
  for (const p of m.parties) doc.text(`${p.name} (${p.role})`, { align: "center", width: W });
  doc.moveDown(2).fillColor("#555").text(`Pack version ${versionNo} | Issued ${date}`, { align: "center", width: W }).fillColor("black");

  doc.addPage(); doc.x = 60;
  h1("1. Executive Summary");
  if (m.kase.exec_summary || m.kase.description) cited(m.kase.exec_summary || m.kase.description);
  for (const c of m.claims) { doc.font("B").fontSize(10).text(`${c.ref} ${c.title}`); cited(c.content.summary.split(/\n/)[0]); }
  doc.font("B").fontSize(10).text("Overall outcome sought: ", { continued: true }).font("R").text(`${m.kase.outcome_sought || ""} Total amount claimed (excluding overlapping and alternative claims): ${money(m.total)}.`);

  doc.addPage(); doc.x = 60;
  h1("2. Claim Schedule");
  tbl(["Claim", "Description", "Amount / remedy", "Status", "Relationship", "Contribution", "Calculation source"],
    [...m.schedule.map((s) => [{ t: s.ref }, { t: s.title }, { t: s.amount != null ? money(s.amount) : s.remedy || "" }, { t: s.status }, { t: s.relation }, { t: money(s.contribution) }, { t: s.source, ref: s.source ? s.source.split(":")[0] : undefined }]),
     [{ t: "" }, { t: "Total" }, { t: "" }, { t: "" }, { t: "" }, { t: money(m.total) }, { t: "" }]], [8, 22, 14, 10, 18, 12, 16]);
  doc.font("R").fontSize(8).fillColor("#555").text("Alternative and overlapping claims are listed for completeness and are not added to the total.").fillColor("black");

  doc.addPage(); doc.x = 60;
  h1("3. Detailed Claims");
  for (const c of m.claims) {
    const k = c.content;
    h2(`${c.ref} ${c.title}`);
    doc.font("R").fontSize(8).fillColor("#555").text(`Approved claim version ${c.version.version_no}, ${c.version.approved_at.slice(0, 10)}`).fillColor("black");
    h3("Claim Amount");
    doc.font("B").fontSize(10).text("Amount sought: ", { continued: true }).font("R").text(k.amount != null ? `${money(k.amount)} (${k.amount_status})` : "Non-financial");
    if (k.remedy_text) doc.font("B").text("Outcome sought: ", { continued: true }).font("R").text(k.remedy_text);
    if (k.amount_basis) { doc.font("B").text("How calculated:"); cited(k.amount_basis); }
    if (c.relation_type !== "independent") doc.font("B").text("Relationship: ", { continued: true }).font("R").text(m.schedule.find((s) => s.ref === c.ref)!.relation);
    h3("Summary"); cited(k.summary);
    h3("Detail"); cited(k.detail);
    h3("Attached Evidence");
    tbl(["Ref", "Point addressed", "Relation", "Source and location"], (k.attached_evidence || []).map((a: any) => {
      const e = m.evidence.find((x) => x.ref === a.ref);
      return [{ t: a.ref, ref: e ? a.ref : undefined }, { t: a.point }, { t: a.relation }, { t: e ? e.citation.replace(/^EV-\d+: /, "") : "not found" }];
    }), [10, 40, 12, 38]);
  }

  doc.addPage(); doc.x = 60;
  h1("4. Evidence Index");
  tbl(["Ref", "Exhibit", "Source document / report and version", "Location", "Cited in"],
    m.exhibits.map((e) => [{ t: e.ref, ref: e.ref }, { t: e.no }, { t: e.source?.type === "report" ? `Report ${e.source.ref} (${e.source.scenario})` : `${e.source?.title} (${e.source?.version_label})` }, { t: locText(e) }, { t: m.claims.filter((c) => JSON.stringify(c.content).includes(e.ref)).map((c) => c.ref).join(", ") }]),
    [10, 10, 40, 25, 15]);
  if (m.reports.length) {
    h2("Financial reports relied on");
    for (const r of m.reports) {
      const s = r.snapshot;
      h3(`${r.ref}: ${s.scenario.name}`);
      doc.addNamedDestination(anchor(r.ref));
      doc.font("R").fontSize(8).text(`Generated ${s.generated_at.slice(0, 10)} | Period ${s.period.from} to ${s.period.to} | Sources: ${s.sources.map((x: any) => `${x.title} (${x.version})`).join("; ")}`);
      if (s.assumptions?.length) doc.text(`Assumptions: ${s.assumptions.join("; ")}`);
      doc.moveDown(0.3);
      tbl(["Line", "Item", "Calculation", "Basis", "Amount"], s.calculation.map((l: any) => [{ t: l.key }, { t: l.label }, { t: l.formula + (l.rows.length ? ` (source rows ${l.rows.join(", ")})` : "") }, { t: l.basis }, { t: money(l.value) }]), [12, 22, 36, 18, 12]);
    }
  }
  doc.addPage(); doc.x = 60;
  h1("Exhibits");
  for (const e of m.exhibits) {
    h2(`${e.no}: ${e.ref}`, anchor(e.ref));
    doc.font("R").fontSize(8).fillColor("#555").text(e.citation).fillColor("black").moveDown(0.2);
    if (e.explanation) doc.font("B").fontSize(9).text("What it shows: ", { continued: true }).font("R").text(e.explanation);
    doc.moveDown(0.3);
    const y0 = doc.y;
    doc.font("R").fontSize(9).text(e.extract.replace(/\s+/g, " "), 72, y0, { width: W - 12 });
    doc.moveTo(64, y0).lineTo(64, doc.y).lineWidth(2).strokeColor("#1F3A5F").stroke();
    doc.x = 60; doc.moveDown(0.4);
    const img = pageImage(e, m.docs);
    if (img) {
      if (doc.y > doc.page.height - 360) doc.addPage();
      doc.font("R").fontSize(8).text(`Source page ${e.location.page} of ${e.source.title} (${e.source.version_label}):`);
      doc.image(img, { fit: [W * 0.6, 330] }).moveDown(0.5);
      doc.x = 60;
    }
  }
  doc.addPage(); doc.x = 60;
  h1("Appendix: Traceability");
  tbl(["Item", "Version / fingerprint"], [
    ...m.manifest.claims.map((c: any) => [{ t: `Claim ${c.ref}` }, { t: `claim version ${c.claim_version}, approved ${c.approved_at}` }]),
    ...m.manifest.documents.map((d: any) => [{ t: `Document: ${d.title}` }, { t: `${d.version}, sha256 ${String(d.sha256).slice(0, 16)}…` }]),
    ...m.manifest.reports.map((r: any) => [{ t: `Report ${r.ref}` }, { t: `result ${money(r.result)}, generated ${r.created_at}` }]),
    ...m.manifest.evidence.map((e: any) => [{ t: `Evidence ${e.ref}` }, { t: `fingerprint ${e.fingerprint}` }]),
  ], [45, 55]);

  const range = doc.bufferedPageRange();
  for (let i = 1; i < range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font("R").fontSize(7).fillColor("#777").text(`${m.kase.title} | Dispute pack v${versionNo} | Page ${i + 1} of ${range.count}`, 60, doc.page.height - 40, { width: W, align: "center", lineBreak: false });
  }
  doc.end();
  await new Promise((res) => out.on("finish", res));
}

/* ------------------------------------------------------------------ issue */

export async function issuePack(caseId: number, userId: number) {
  const versionNo = (get("SELECT MAX(version_no) m FROM packs WHERE case_id=?", caseId)?.m || 0) + 1;
  const m = buildPackModel(caseId, versionNo);
  // Exhibits show the cited PDF page, which pdftoppm renders from a file on this machine.
  for (const d of m.docs.values()) if (d?.kind === "pdf" && d.file_path) d.local = await localPath(d.file_path);
  const stamp = new Date().toISOString().slice(0, 10);
  const base = `${(m.kase.reference || "case" + caseId).replace(/[^\w-]+/g, "_")}_dispute_pack_v${versionNo}_${stamp}`;
  const docx = `packs/${caseId}/${base}.docx`;
  const pdf = `packs/${caseId}/${base}.pdf`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pack_"));
  try {
    await renderDocx(m, versionNo, path.join(tmp, "pack.docx"));
    await renderPdf(m, versionNo, path.join(tmp, "pack.pdf"));
    await saveBlob(docx, fs.readFileSync(path.join(tmp, "pack.docx")));
    await saveBlob(pdf, fs.readFileSync(path.join(tmp, "pack.pdf")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const r = run("INSERT INTO packs (case_id, version_no, title, docx_path, pdf_path, manifest, issued_by) VALUES (?,?,?,?,?,?,?)",
    caseId, versionNo, `Dispute pack v${versionNo} (${stamp})`, docx, pdf, JSON.stringify(m.manifest), userId);
  return { id: r.id, version_no: versionNo };
}
