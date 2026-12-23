import "./pdftools.ts";
import { HttpError, fail } from "./errors.ts";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, AlignmentType,
  Bookmark, InternalHyperlink, ImageRun, Header, Footer, PageNumber, ShadingType, BorderStyle, TabStopType, TabStopPosition,
} from "docx";
import { all, get, run, J } from "./db.ts";
import { saveBlob, localPath } from "./storage.ts";
import { evidenceView, reportView, sourceChanges } from "./ai.ts";
import { areaFile } from "./thumbs.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const money = (n: number | null | undefined) => (n == null ? "" : `${Number(n) < 0 ? "−" : ""}$${Math.abs(Number(n)).toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const anchor = (ref: string) => "x_" + ref.replace(/[^A-Za-z0-9]/g, "_");

/* ------------------------------------------------------------------ pack model */

const approvedClaims = (caseId: number) => all("SELECT * FROM claims WHERE case_id=? AND status='approved' AND deleted_at IS NULL ORDER BY sort_order, id", caseId).map((c) => {
  const v = get("SELECT * FROM claim_versions WHERE claim_id=? ORDER BY version_no DESC LIMIT 1", c.id);
  return { ...c, version: v, content: J(v.content), inputs: J(v.inputs) };
});

/** Evidence and report references in a text, as written in its square brackets: "EV-001", "FR-2 v1". */
const refsIn = (text: string | null | undefined) => [...(text ?? "").matchAll(/\[([^\]]+)\]/g)]
  .flatMap((m) => m[1].match(/\bEV-\d+|\bFR-\d+(?: v\d+)?/g) ?? []);

export type PackNote = { claim_id: number | null; ref: string; message: string };
/**
 * Blockers stop a pack: it would show text nobody approved, an unfinished passage or a reference that leads nowhere.
 * Warnings do not: an approved claim may go on citing the version it was written from.
 */
export function packCheck(caseId: number): { blockers: PackNote[]; warnings: PackNote[] } {
  const blockers: PackNote[] = [], warnings: PackNote[] = [];
  const check = (claim_id: number | null, ref: string, texts: (string | null | undefined)[], more: string[] = []) => {
    const block = (message: string) => blockers.push({ claim_id, ref, message });
    if (texts.some((t) => /\[GAP:/i.test(t ?? ""))) block("The text still has a [GAP: …] note. Fill it in or take it out.");
    const refs = [...new Set([...texts.flatMap(refsIn), ...more])];
    const evidence = refs.filter((r) => r.startsWith("EV")).map((r) => ({ ref: r, row: get("SELECT updated_at FROM evidence WHERE case_id=? AND ref=? AND deleted_at IS NULL", caseId, r) }));
    const missing = [...evidence.filter((e) => !e.row).map((e) => e.ref), ...refs.filter((r) => r.startsWith("FR") && !get("SELECT 1 FROM reports WHERE case_id=? AND ref=?", caseId, r))];
    if (missing.length) block(`${missing.join(", ")} ${missing.length === 1 ? "is cited but does" : "are cited but do"} not exist in this case. Correct the reference${missing.length === 1 ? "" : "s"}.`);
    return evidence.filter((e) => e.row);
  };
  for (const c of approvedClaims(caseId)) {
    const k = c.content;
    const cited = check(c.id, c.ref, [k.summary, k.detail, k.amount_basis, k.remedy_text], [...(k.attached_evidence || []).map((a: any) => a.ref), ...(k.amount_report_ref ? [k.amount_report_ref] : [])]);
    // The exhibits print "What it shows" as it stands now, so it has to be what was approved.
    const edited = cited.filter((e) => get("SELECT 1 FROM evidence WHERE case_id=? AND ref=? AND updated_at>created_at AND updated_at>=?", caseId, e.ref, c.version.approved_at)).map((e) => e.ref);
    if (edited.length) blockers.push({ claim_id: c.id, ref: c.ref, message: `${edited.join(", ")} was edited after this claim was approved. Read it again and approve the claim again.` });
    for (const message of sourceChanges(c.inputs)) if (!edited.some((r) => message.startsWith(`Evidence ${r} was edited`))) warnings.push({ claim_id: c.id, ref: c.ref, message });
  }
  const kase = get("SELECT exec_summary, description, outcome_sought FROM cases WHERE id=?", caseId);
  check(null, "Executive summary", [kase.exec_summary || kase.description, kase.outcome_sought]);
  return { blockers, warnings };
}

export function buildPackModel(caseId: number, versionNo: number) {
  const kase = get("SELECT * FROM cases WHERE id=?", caseId);
  const claims = approvedClaims(caseId);
  if (!claims.length) throw new HttpError(409, "No approved claims to include. Approve at least one claim first.");

  // evidence cited: attached evidence of each approved claim + refs cited in the text
  const evRefs = new Set<string>();
  const repRefs = new Set<string>();
  for (const c of claims) {
    for (const a of c.content.attached_evidence || []) evRefs.add(a.ref);
    for (const r of [c.content.summary, c.content.detail, c.content.amount_basis].flatMap(refsIn)) (r.startsWith("EV") ? evRefs : repRefs).add(r);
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
/** Width and height of a PNG, from its header. */
const pngSize = (b: Buffer) => ({ width: b.readUInt32BE(16), height: b.readUInt32BE(20) });
const areaNote = (e: any) => `${e.source.kind === "pdf" ? `Area of page ${e.location.page}` : cap(e.location.label)} of ${e.source.title} (${e.source.version_label}), cut from the original file`;
/** The OCR caption of an area, marked as such: the image is the evidence. */
/** Said wherever a person corrected machine-read text, so a reader knows to compare it with the page. */
const fixNote = (e: any) => (e.extract_fix != null && !e.location.region ? "This page was read by OCR and the text was corrected by hand. Compare it with the source page." : "");
const ocrNote = (e: any) => (e.location.ocr ? `${e.extract_fix != null ? "OCR text (read by machine, corrected by hand" : "OCR text (read by machine"}, check against the image): ${e.location.ocr.replace(/\s+/g, " ")}` : "");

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

/* ------------------------------------------------------------------ shared wording and format */

const NAVY = "1F3A5F", INK = "1B1F27", MUTED = "5B6472", RULE = "C9D1DC", ZEBRA = "F4F6F9", TOTAL = "E7ECF3";
// Formal long dates ("16 December 2026"); stored values are ISO, read as UTC so the day never shifts.
const fmtDate = (s: unknown) => {
  const d = new Date(String(s ?? "").slice(0, 10) + "T00:00:00Z");
  return Number.isNaN(d.getTime()) ? String(s ?? "") : d.toLocaleDateString("en-NZ", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
};
const cap = (s: string | null | undefined) => (s ? s[0].toUpperCase() + s.slice(1) : "");
// Older approved versions of a money claim may carry no amount; say so instead of calling it non-monetary.
const amountText = (c: any) => (c.content.amount != null ? `${money(c.content.amount)} (${c.content.amount_status})` : c.remedy_type === "non_financial" ? "Non-monetary relief" : "Amount not yet stated");
const sourceText = (e: any) => (e.source?.type === "report" ? `Financial report ${e.source.ref} (${e.source.scenario})` : `${e.source?.title} (${e.source?.version_label})`);
const citedIn = (m: Model, ref: string) => m.claims.filter((c) => JSON.stringify(c.content).includes(ref)).map((c) => c.ref).join(", ");
const SCHEDULE_NOTE = "Claims advanced in the alternative, and claims that overlap another claim, are set out for completeness and are not added to the total.";
const TRACE_NOTE = "This appendix records the exact versions relied on, so that every statement in this pack can be traced to its source.";

function coverFacts(m: Model, versionNo: number): [string, string][] {
  return [
    ...m.parties.map((p: any) => [p.role, p.name] as [string, string]),
    ...(m.kase.reference ? [["Reference", m.kase.reference] as [string, string]] : []),
    ["Pack version", `Version ${versionNo}`],
    ["Date of issue", fmtDate(new Date().toISOString())],
    ["Claims included", m.claims.map((c) => c.ref).join(", ")],
    ...(m.schedule.some((s) => s.amount != null) ? [["Total amount claimed", money(m.total)] as [string, string]] : []),
  ];
}
function claimFacts(m: Model, c: Model["claims"][number]): [string, string][] {
  const k = c.content;
  return [
    ["Amount claimed", amountText(c)],
    ...(k.remedy_text ? [["Relief sought", k.remedy_text] as [string, string]] : []),
    ...(c.relation_type !== "independent" ? [["Relationship to other claims", m.schedule.find((s) => s.ref === c.ref)!.relation] as [string, string]] : []),
    ["Approved", `Version ${c.version.version_no}, ${fmtDate(c.version.approved_at)}`],
  ];
}
const scheduleRows = (m: Model) => m.schedule.map((s) => [s.ref, s.title, s.amount != null ? money(s.amount) : s.remedy || "", cap(s.status), s.relation, money(s.contribution), s.source]);
const traceRows = (m: Model): [string, string][] => [
  ...m.manifest.claims.map((c: any) => [`Claim ${c.ref}`, `Version ${c.claim_version}, approved ${fmtDate(c.approved_at)}`] as [string, string]),
  ...m.manifest.documents.map((d: any) => [`Document: ${d.title}`, `${d.version}, SHA-256 ${String(d.sha256).slice(0, 16)}…`] as [string, string]),
  ...m.manifest.reports.map((r: any) => [`Financial report ${r.ref}`, `Result ${money(r.result)}, generated ${fmtDate(r.created_at)}`] as [string, string]),
  ...m.manifest.evidence.map((e: any) => [`Evidence ${e.ref}`, `Fingerprint ${e.fingerprint}`] as [string, string]),
];
const reportMeta = (s: any) => `Generated ${fmtDate(s.generated_at)}. Period: ${fmtDate(s.period.from)} to ${fmtDate(s.period.to)}. Sources: ${s.sources.map((x: any) => `${x.title} (${x.version})`).join("; ")}.`;

/* ------------------------------------------------------------------ Word */

type Run = TextRun | InternalHyperlink;
function citedRuns(text: string, knownRefs: Set<string>): Run[] {
  const out: Run[] = [];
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
const paras = (text: string, refs: Set<string>) => (text || "").split(/\n+/).filter((t) => t.trim()).map((t) => new Paragraph({ alignment: AlignmentType.JUSTIFIED, children: citedRuns(t, refs), spacing: { after: 140, line: 300 } }));
const thin = { style: BorderStyle.SINGLE, size: 4, color: RULE };
const none = { style: BorderStyle.NONE, size: 0, color: "auto" };
const tableLook = { width: { size: 100, type: WidthType.PERCENTAGE }, margins: { top: 70, bottom: 70, left: 110, right: 110 }, borders: { top: thin, bottom: thin, insideHorizontal: thin, left: none, right: none, insideVertical: none } };
const cell = (t: string | Run[], o: { kind?: "head" | "total"; zebra?: boolean; right?: boolean; w?: number } = {}) =>
  new TableCell({
    width: o.w ? { size: o.w, type: WidthType.PERCENTAGE } : undefined,
    shading: o.kind || o.zebra ? { type: ShadingType.CLEAR, fill: o.kind === "head" ? NAVY : o.kind === "total" ? TOTAL : ZEBRA, color: "auto" } : undefined,
    children: [new Paragraph({ alignment: o.right ? AlignmentType.RIGHT : AlignmentType.LEFT, children: typeof t === "string" ? [new TextRun({ text: t, bold: !!o.kind, size: 18, color: o.kind === "head" ? "FFFFFF" : undefined })] : t })],
  });
const table = (head: string[], rows: (string | Run[])[][], widths: number[], o: { right?: number[]; total?: boolean } = {}) =>
  new Table({
    ...tableLook,
    rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: head.map((h, i) => cell(h, { kind: "head", w: widths[i], right: o.right?.includes(i) })) }),
      ...rows.map((r, n) => new TableRow({ cantSplit: true, children: r.map((c, i) => cell(c, { w: widths[i], right: o.right?.includes(i), zebra: n % 2 === 1, kind: o.total && n === rows.length - 1 ? "total" : undefined })) })),
    ],
  });
const facts = (rows: [string, string][]) =>
  new Table({
    ...tableLook,
    rows: rows.map(([k, v]) => new TableRow({ cantSplit: true, children: [
      new TableCell({ width: { size: 32, type: WidthType.PERCENTAGE }, shading: { type: ShadingType.CLEAR, fill: ZEBRA, color: "auto" }, children: [new Paragraph({ children: [new TextRun({ text: k, size: 19, color: MUTED })] })] }),
      new TableCell({ width: { size: 68, type: WidthType.PERCENTAGE }, children: [new Paragraph({ children: [new TextRun({ text: v, bold: true, size: 21 })] })] }),
    ] })),
  });
const H = (t: string, level: any, bookmark?: string, pageBreakBefore = false) => new Paragraph({ heading: level, pageBreakBefore, keepNext: true, children: bookmark ? [new Bookmark({ id: bookmark, children: [new TextRun(t)] })] : [new TextRun(t)] });
const link = (ref: string, text = ref) => new InternalHyperlink({ anchor: anchor(ref), children: [new TextRun({ text, style: "Hyperlink", size: 18 })] });
const note = (t: string) => new Paragraph({ spacing: { before: 140, after: 140 }, children: [new TextRun({ text: t, italics: true, size: 19, color: MUTED })] });
const gap = () => new Paragraph({ spacing: { after: 60 }, children: [] });

export async function renderDocx(m: Model, versionNo: number, file: string) {
  const refs = new Set([...m.evidence.map((e) => e.ref), ...m.reports.map((r) => r.ref)]);
  const body: any[] = [];
  const sections: [string, string][] = [["1. Executive Summary", "s_summary"], ["2. Claim Schedule", "s_schedule"], ["3. Detailed Claims", "s_claims"], ["4. Evidence Index", "s_evidence"], ["Exhibits", "s_exhibits"], ["Appendix: Traceability", "s_trace"]];

  // Cover
  body.push(new Paragraph({ spacing: { before: 2600, after: 160 }, children: [new TextRun({ text: "DISPUTE PACK", bold: true, size: 24, color: NAVY, characterSpacing: 60 })] }));
  body.push(new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: m.kase.title, bold: true, size: 56 })] }));
  body.push(new Paragraph({ spacing: { after: 500 }, indent: { right: 7600 }, border: { bottom: { style: BorderStyle.SINGLE, size: 24, color: NAVY, space: 1 } }, children: [] }));
  body.push(facts(coverFacts(m, versionNo)));

  // Contents: links only, so the file opens without Word asking to update fields.
  body.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: [new TextRun("Contents")] }));
  for (const [t, id] of sections) {
    body.push(new Paragraph({ spacing: { before: 120 }, children: [new InternalHyperlink({ anchor: id, children: [new TextRun({ text: t, bold: true })] })] }));
    if (id === "s_claims") for (const c of m.claims) body.push(new Paragraph({ indent: { left: 400 }, children: [new InternalHyperlink({ anchor: anchor(c.ref), children: [new TextRun(`${c.ref}  ${c.title}`)] })] }));
  }

  // 1. Executive summary
  body.push(H(sections[0][0], HeadingLevel.HEADING_1, sections[0][1], true));
  if (m.kase.exec_summary || m.kase.description) body.push(...paras(m.kase.exec_summary || m.kase.description, refs));
  body.push(H("Claims in this pack", HeadingLevel.HEADING_3));
  for (const c of m.claims) {
    body.push(new Paragraph({ keepNext: true, spacing: { before: 120 }, children: [new TextRun({ text: `${c.ref}  ${c.title}`, bold: true })] }));
    body.push(...paras(c.content.summary.split(/\n/)[0], refs));
  }
  body.push(H("Outcome sought", HeadingLevel.HEADING_3));
  if (m.kase.outcome_sought) body.push(...paras(m.kase.outcome_sought, refs));
  body.push(new Paragraph({ children: [new TextRun({ text: "Total amount claimed, excluding overlapping and alternative claims: " }), new TextRun({ text: money(m.total), bold: true })] }));

  // 2. Claim schedule
  body.push(H(sections[1][0], HeadingLevel.HEADING_1, sections[1][1], true));
  body.push(table(["Claim", "Description", "Amount or relief", "Status", "Relationship", "Counted in total", "Calculation"],
    [...scheduleRows(m).map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], r[6] ? [link(r[6].split(":")[0], r[6])] : ""]), ["", "Total", "", "", "", money(m.total), ""]],
    [9, 20, 14, 13, 17, 14, 13], { right: [2, 5], total: true }));
  body.push(note(SCHEDULE_NOTE));

  // 3. Detailed claims
  body.push(H(sections[2][0], HeadingLevel.HEADING_1, sections[2][1], true));
  m.claims.forEach((c, i) => {
    const k = c.content;
    body.push(H(`${c.ref}  ${c.title}`, HeadingLevel.HEADING_2, anchor(c.ref), i > 0));
    body.push(H("Claim Amount", HeadingLevel.HEADING_3));
    body.push(facts(claimFacts(m, c)), gap());
    if (k.amount_basis) body.push(new Paragraph({ keepNext: true, children: [new TextRun({ text: "Basis of calculation", bold: true })] }), ...paras(k.amount_basis, refs));
    body.push(H("Summary", HeadingLevel.HEADING_3), ...paras(k.summary, refs));
    body.push(H("Detail", HeadingLevel.HEADING_3), ...paras(k.detail, refs));
    body.push(H("Attached Evidence", HeadingLevel.HEADING_3));
    body.push(table(["Ref", "Point addressed", "Relation", "Source and location"],
      (k.attached_evidence || []).map((a: any) => {
        const e = m.evidence.find((x) => x.ref === a.ref);
        return [[link(a.ref)], a.point, cap(a.relation), e ? e.citation.replace(/^EV-\d+: /, "") : "Not found"];
      }), [10, 38, 13, 39]));
  });

  // 4. Evidence index and exhibits
  body.push(H(sections[3][0], HeadingLevel.HEADING_1, sections[3][1], true));
  body.push(table(["Ref", "Exhibit", "Source and version", "Location", "Cited in"],
    m.exhibits.map((e) => [[link(e.ref)], e.no, sourceText(e), locText(e), citedIn(m, e.ref)]), [10, 12, 40, 23, 15]));
  if (m.reports.length) {
    body.push(H("Financial reports relied on", HeadingLevel.HEADING_2));
    for (const r of m.reports) {
      const s = r.snapshot;
      body.push(H(`${r.ref}: ${s.scenario.name}`, HeadingLevel.HEADING_3, anchor(r.ref)));
      body.push(note(reportMeta(s)));
      if (s.assumptions?.length) body.push(new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: "Assumptions: ", bold: true }), new TextRun(s.assumptions.join("; "))] }));
      body.push(table(["Line", "Item", "Calculation", "Basis", "Amount"], s.calculation.map((l: any) => [l.key, l.label, l.formula + (l.rows.length ? ` (source rows ${l.rows.join(", ")})` : ""), l.basis, money(l.value)]), [12, 22, 34, 18, 14], { right: [4] }));
    }
  }
  body.push(H(sections[4][0], HeadingLevel.HEADING_1, sections[4][1], true));
  for (const e of m.exhibits) {
    body.push(H(`${e.no}  ·  ${e.ref}`, HeadingLevel.HEADING_2, anchor(e.ref)));
    body.push(note(e.citation));
    if (e.explanation) body.push(new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: "What it shows: ", bold: true }), new TextRun(e.explanation)] }));
    if (e.crop) {
      const { width, height } = pngSize(e.crop), k = Math.min(1, 440 / width, 520 / height);
      body.push(note(areaNote(e)));
      body.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 120 }, children: [new ImageRun({ type: "png", data: e.crop, transformation: { width: Math.round(width * k), height: Math.round(height * k) } })] }));
      if (e.location.ocr) body.push(note(ocrNote(e)));
      continue;
    }
    body.push(new Paragraph({ indent: { left: 300, right: 300 }, spacing: { before: 80, after: 160, line: 300 }, shading: { type: ShadingType.CLEAR, fill: ZEBRA, color: "auto" }, border: { left: { style: BorderStyle.SINGLE, size: 18, color: NAVY, space: 10 } }, children: [new TextRun({ text: e.extract.replace(/\s+/g, " "), italics: true })] }));
    if (fixNote(e)) body.push(note(fixNote(e)));
    const img = pageImage(e, m.docs);
    if (img) {
      body.push(note(`Source: page ${e.location.page} of ${e.source.title} (${e.source.version_label})`));
      body.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type: "png", data: img, transformation: { width: 300, height: 424 } })] }));
    }
  }

  // Traceability appendix
  body.push(H(sections[5][0], HeadingLevel.HEADING_1, sections[5][1], true));
  body.push(note(TRACE_NOTE));
  body.push(table(["Item", "Version or fingerprint"], traceRows(m), [45, 55]));

  const small = (children: any[]) => new Paragraph({ tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX }], children });
  const sm = (text: string) => new TextRun({ text, size: 16, color: MUTED });
  const heading = (size: number, before: number, after: number) => ({ run: { font: "Times New Roman", bold: true, size, color: NAVY }, paragraph: { spacing: { before, after } } });
  const doc = new Document({
    creator: "Dispute Evidence and Claim Platform", title: `${m.kase.title}: dispute pack version ${versionNo}`,
    styles: { default: { document: { run: { font: "Times New Roman", size: 22, color: INK } }, heading1: heading(34, 0, 240), heading2: heading(27, 320, 140), heading3: heading(23, 260, 100) } },
    features: { updateFields: false },
    sections: [{
      properties: { titlePage: true, page: { margin: { top: 1300, bottom: 1200, left: 1250, right: 1250 } } },
      headers: {
        first: new Header({ children: [new Paragraph({ children: [] })] }),
        default: new Header({ children: [new Paragraph({ tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX }], border: { bottom: { ...thin, space: 6 } }, children: [sm(m.kase.title), sm(`\tDispute pack, version ${versionNo}`)] })] }),
      },
      footers: {
        first: new Footer({ children: [new Paragraph({ children: [] })] }),
        default: new Footer({ children: [small([sm(m.kase.reference ? `Reference ${m.kase.reference}` : ""), sm("\tPage "), new TextRun({ children: [PageNumber.CURRENT], size: 16, color: MUTED }), sm(" of "), new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: MUTED })])] }),
      },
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

type Cell = { t: string; ref?: string };
export async function renderPdf(m: Model, versionNo: number, file: string) {
  const M = 62, TOP = 78, BOT = 70;
  const c = (hex: string) => "#" + hex;
  const doc = new PDFDocument({ size: "A4", margins: { top: TOP, bottom: BOT, left: M, right: M }, bufferPages: true, info: { Title: `${m.kase.title}: dispute pack version ${versionNo}` } });
  const out = fs.createWriteStream(file);
  doc.pipe(out);
  doc.registerFont("R", path.join(here, "fonts/LiberationSerif-Regular.ttf"));
  doc.registerFont("B", path.join(here, "fonts/LiberationSerif-Bold.ttf"));
  doc.registerFont("I", path.join(here, "fonts/LiberationSerif-Italic.ttf"));
  const refs = new Set([...m.evidence.map((e) => e.ref), ...m.reports.map((r) => r.ref)]);
  const PW = doc.page.width, PH = doc.page.height, W = PW - 2 * M;
  const bodyH = PH - TOP - BOT;
  const toc: { t: string; page: number; dest: string; level: number }[] = [];
  const pageNo = () => { const r = doc.bufferedPageRange(); return r.start + r.count; };
  const room = (h: number) => { if (doc.y + h > PH - BOT) doc.addPage(); doc.x = M; };
  const h1 = (t: string) => {
    doc.addPage();
    const dest = `s_${toc.length}`;
    toc.push({ t, page: pageNo(), dest, level: 1 });
    doc.font("B").fontSize(19).fillColor(c(NAVY)).text(t, M, TOP, { width: W, destination: dest });
    const y = doc.y + 5;
    doc.moveTo(M, y).lineTo(M + W, y).lineWidth(1.2).strokeColor(c(NAVY)).stroke();
    doc.x = M; doc.y = y + 16; doc.fillColor(c(INK));
  };
  const h2 = (t: string, dest?: string, inToc = false) => {
    room(110);
    if (doc.y > TOP + 30) doc.moveDown(0.9);
    if (inToc && dest) toc.push({ t, page: pageNo(), dest, level: 2 });
    doc.font("B").fontSize(14.5).fillColor(c(NAVY)).text(t, M, doc.y, { width: W, destination: dest }).moveDown(0.35).fillColor(c(INK));
  };
  const h3 = (t: string) => { room(70); doc.moveDown(0.7).font("B").fontSize(12).fillColor(c(NAVY)).text(t, M, doc.y, { width: W }).moveDown(0.3).fillColor(c(INK)); };
  const para = (t: string, font = "R", size = 11, color = INK) => { doc.font(font).fontSize(size).fillColor(c(color)).text(t, M, doc.y, { width: W, lineGap: 3, align: "justify" }).moveDown(0.5).fillColor(c(INK)); };
  const note = (t: string) => { doc.font("I").fontSize(9.5).fillColor(c(MUTED)).text(t, M, doc.y, { width: W, lineGap: 2 }).moveDown(0.5).fillColor(c(INK)); };
  const cited = (text: string) => {
    for (const p of (text || "").split(/\n+/).filter((t) => t.trim())) {
      const pieces: { t: string; ref?: string; gap?: boolean }[] = [];
      let last = 0;
      for (const mm of p.matchAll(/\[([^\]]+)\]/g)) {
        if (mm.index! > last) pieces.push({ t: p.slice(last, mm.index) });
        if (/^GAP:/i.test(mm[1])) pieces.push({ t: mm[0], gap: true });
        else {
          // The brackets ride with the first and last reference, so a line never ends on a lone "[".
          const parts = mm[1].split(/(;|,)/);
          parts.forEach((part, n) => {
            const r = part.trim().split(":")[0].trim();
            const t = (n === 0 ? "[" : "") + part + (n === parts.length - 1 ? "]" : "");
            pieces.push(refs.has(r) ? { t, ref: r } : { t });
          });
        }
        last = mm.index! + mm[0].length;
      }
      if (last < p.length) pieces.push({ t: p.slice(last) });
      doc.font("R").fontSize(11).x = M;
      pieces.forEach((pc, i) => {
        doc.fillColor(pc.ref ? "#1a56b0" : pc.gap ? "#a15c00" : c(INK)).text(pc.t, { continued: i < pieces.length - 1, goTo: pc.ref ? anchor(pc.ref) : undefined, underline: !!pc.ref, width: W, lineGap: 3 });
      });
      doc.fillColor(c(INK)).moveDown(0.5);
    }
  };
  const tbl = (head: string[], rows: Cell[][], widths: number[], o: { right?: number[]; total?: boolean } = {}) => {
    const cols = widths.map((w) => (w / 100) * W), pad = 5;
    const headCells = head.map((t) => ({ t }));
    const draw = (cells: Cell[], kind: "head" | "row" | "total", n: number) => {
      const font = kind === "row" ? "R" : "B";
      doc.font(font).fontSize(9);
      const hgt = Math.max(...cells.map((x, j) => doc.heightOfString(x.t || " ", { width: cols[j] - 2 * pad, lineGap: 1.5 }))) + 2 * pad;
      // The header row is repeated when a table runs on to a new page.
      if (doc.y + hgt > PH - BOT) { doc.addPage(); if (kind !== "head") draw(headCells, "head", 0); doc.font(font).fontSize(9); }
      const y = doc.y;
      if (kind === "head") doc.rect(M, y, W, hgt).fill(c(NAVY));
      else if (kind === "total") doc.rect(M, y, W, hgt).fill(c(TOTAL));
      else if (n % 2) doc.rect(M, y, W, hgt).fill(c(ZEBRA));
      let x = M;
      cells.forEach((cl, j) => {
        doc.fillColor(kind === "head" ? "white" : cl.ref ? "#1a56b0" : c(INK)).text(cl.t || "", x + pad, y + pad, { width: cols[j] - 2 * pad, lineGap: 1.5, align: o.right?.includes(j) ? "right" : "left", goTo: cl.ref ? anchor(cl.ref) : undefined, underline: !!cl.ref });
        x += cols[j];
      });
      doc.moveTo(M, y + hgt).lineTo(M + W, y + hgt).lineWidth(0.5).strokeColor(c(RULE)).stroke();
      doc.x = M; doc.y = y + hgt; doc.fillColor(c(INK));
    };
    draw(headCells, "head", 0);
    rows.forEach((r, n) => draw(r, o.total && n === rows.length - 1 ? "total" : "row", n));
    doc.moveDown(0.7);
  };
  const facts = (rows: [string, string][], valueSize = 11) => {
    const kw = 160, pad = 7;
    const hs = rows.map(([k, v]) => Math.max(doc.font("R").fontSize(10).heightOfString(k, { width: kw - 2 * pad }), doc.font("B").fontSize(valueSize).heightOfString(v, { width: W - kw - 2 * pad, lineGap: 2 })) + 2 * pad);
    room(hs.reduce((a, b) => a + b, 0) + 6);
    let y = doc.y;
    doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor(c(RULE)).stroke();
    rows.forEach(([k, v], i) => {
      doc.rect(M, y, kw, hs[i]).fill(c(ZEBRA));
      doc.font("R").fontSize(10).fillColor(c(MUTED)).text(k, M + pad, y + pad, { width: kw - 2 * pad });
      doc.font("B").fontSize(valueSize).fillColor(c(INK)).text(v, M + kw + pad, y + pad, { width: W - kw - 2 * pad, lineGap: 2 });
      y += hs[i];
      doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor(c(RULE)).stroke();
    });
    doc.x = M; doc.y = y + 12;
  };

  // Cover
  doc.rect(0, 0, PW, 16).fill(c(NAVY));
  doc.rect(0, PH - 16, PW, 16).fill(c(NAVY));
  doc.font("B").fontSize(12).fillColor(c(NAVY)).text("DISPUTE PACK", M, 190, { characterSpacing: 3 });
  doc.moveDown(0.8).font("B").fontSize(30).fillColor(c(INK)).text(m.kase.title, M, doc.y, { width: W, lineGap: 3 });
  const bar = doc.y + 14;
  doc.rect(M, bar, 70, 3.5).fill(c(NAVY));
  doc.y = bar + 40;
  facts(coverFacts(m, versionNo), 12);

  // Contents page: reserved now, written at the end when the page numbers are known.
  doc.addPage();

  h1("1. Executive Summary");
  if (m.kase.exec_summary || m.kase.description) cited(m.kase.exec_summary || m.kase.description);
  h3("Claims in this pack");
  for (const cl of m.claims) { room(60); doc.font("B").fontSize(11).text(`${cl.ref}  ${cl.title}`, M, doc.y, { width: W }).moveDown(0.2); cited(cl.content.summary.split(/\n/)[0]); }
  h3("Outcome sought");
  if (m.kase.outcome_sought) para(m.kase.outcome_sought);
  doc.font("R").fontSize(11).text("Total amount claimed, excluding overlapping and alternative claims: ", M, doc.y, { continued: true, width: W }).font("B").text(money(m.total));

  h1("2. Claim Schedule");
  tbl(["Claim", "Description", "Amount or relief", "Status", "Relationship", "Counted in total", "Calculation"],
    [...scheduleRows(m).map((r) => r.map((t, j) => (j === 6 && t ? { t, ref: t.split(":")[0] } : { t }))), ["", "Total", "", "", "", money(m.total), ""].map((t) => ({ t }))],
    [9, 20, 14, 13, 17, 14, 13], { right: [2, 5], total: true });
  note(SCHEDULE_NOTE);

  h1("3. Detailed Claims");
  m.claims.forEach((cl, i) => {
    const k = cl.content;
    if (i > 0) doc.addPage();
    h2(`${cl.ref}  ${cl.title}`, anchor(cl.ref), true);
    h3("Claim Amount");
    facts(claimFacts(m, cl));
    if (k.amount_basis) { room(50); doc.font("B").fontSize(11).text("Basis of calculation", M, doc.y).moveDown(0.2); cited(k.amount_basis); }
    h3("Summary"); cited(k.summary);
    h3("Detail"); cited(k.detail);
    h3("Attached Evidence");
    tbl(["Ref", "Point addressed", "Relation", "Source and location"], (k.attached_evidence || []).map((a: any) => {
      const e = m.evidence.find((x) => x.ref === a.ref);
      return [{ t: a.ref, ref: e ? a.ref : undefined }, { t: a.point }, { t: cap(a.relation) }, { t: e ? e.citation.replace(/^EV-\d+: /, "") : "Not found" }];
    }), [10, 38, 13, 39]);
  });

  h1("4. Evidence Index");
  tbl(["Ref", "Exhibit", "Source and version", "Location", "Cited in"],
    m.exhibits.map((e) => [{ t: e.ref, ref: e.ref }, { t: e.no }, { t: sourceText(e) }, { t: locText(e) }, { t: citedIn(m, e.ref) }]), [10, 12, 40, 23, 15]);
  if (m.reports.length) {
    h2("Financial reports relied on");
    for (const r of m.reports) {
      const s = r.snapshot;
      h3(`${r.ref}: ${s.scenario.name}`);
      doc.addNamedDestination(anchor(r.ref));
      note(reportMeta(s));
      if (s.assumptions?.length) para(`Assumptions: ${s.assumptions.join("; ")}`, "R", 10);
      tbl(["Line", "Item", "Calculation", "Basis", "Amount"], s.calculation.map((l: any) => [{ t: l.key }, { t: l.label }, { t: l.formula + (l.rows.length ? ` (source rows ${l.rows.join(", ")})` : "") }, { t: l.basis }, { t: money(l.value) }]), [12, 22, 34, 18, 14], { right: [4] });
    }
  }

  h1("Exhibits");
  for (const e of m.exhibits) {
    if (e.crop) {
      const im = (doc as any).openImage(e.crop);
      const k = Math.min(W / im.width, 420 / im.height, 1.2), w = im.width * k, h = im.height * k;
      room(Math.min(bodyH, 150 + h));
      h2(`${e.no}  ·  ${e.ref}`, anchor(e.ref));
      note(e.citation);
      if (e.explanation) { doc.font("B").fontSize(11).text("What it shows: ", M, doc.y, { continued: true, width: W }).font("R").text(e.explanation, { lineGap: 3 }); doc.moveDown(0.5); }
      note(areaNote(e));
      room(h + 12);
      const x = M + (W - w) / 2, y = doc.y;
      doc.image(im, x, y, { width: w });
      doc.rect(x, y, w, h).lineWidth(0.6).strokeColor(c(RULE)).stroke();
      doc.x = M; doc.y = y + h + 10;
      if (e.location.ocr) note(ocrNote(e));
      continue;
    }
    const quote = e.extract.replace(/\s+/g, " ");
    const qh = doc.font("I").fontSize(10.5).heightOfString(quote, { width: W - 34, lineGap: 3 }) + 20;
    const img = pageImage(e, m.docs);
    // An exhibit stays together with its source page where one page can hold both.
    const whole = 130 + qh + (img ? 380 : 0);
    if (whole < bodyH) room(whole);
    h2(`${e.no}  ·  ${e.ref}`, anchor(e.ref));
    note(e.citation);
    if (e.explanation) { doc.font("B").fontSize(11).text("What it shows: ", M, doc.y, { continued: true, width: W }).font("R").text(e.explanation, { lineGap: 3 }); doc.moveDown(0.5); }
    // A passage longer than a page cannot sit in one shaded box, so it is set as plain text.
    if (qh < bodyH) {
      room(qh);
      const y0 = doc.y;
      doc.rect(M, y0, W, qh).fill(c(ZEBRA));
      doc.rect(M, y0, 3, qh).fill(c(NAVY));
      doc.font("I").fontSize(10.5).fillColor(c(INK)).text(quote, M + 17, y0 + 10, { width: W - 34, lineGap: 3 });
      doc.x = M; doc.y = y0 + qh + 12;
    } else para(quote, "I", 10.5);
    if (fixNote(e)) note(fixNote(e));
    if (img) {
      const im = (doc as any).openImage(img);
      const k = Math.min((W * 0.62) / im.width, 330 / im.height), w = im.width * k, h = im.height * k;
      room(h + 34);
      note(`Source: page ${e.location.page} of ${e.source.title} (${e.source.version_label})`);
      const x = M + (W - w) / 2, y = doc.y;
      doc.image(im, x, y, { width: w });
      doc.rect(x, y, w, h).lineWidth(0.6).strokeColor(c(RULE)).stroke();
      doc.x = M; doc.y = y + h + 12;
    }
  }

  h1("Appendix: Traceability");
  note(TRACE_NOTE);
  tbl(["Item", "Version or fingerprint"], traceRows(m).map(([a, b]) => [{ t: a }, { t: b }]), [45, 55]);

  // Contents (page 2). With very many claims only the main sections are listed, so it stays on one page.
  const total = doc.bufferedPageRange().count;
  doc.switchToPage(1);
  doc.font("B").fontSize(19).fillColor(c(NAVY)).text("Contents", M, TOP);
  let y = doc.y + 5;
  doc.moveTo(M, y).lineTo(M + W, y).lineWidth(1.2).strokeColor(c(NAVY)).stroke();
  y += 22;
  const lines = toc.length * 21 > bodyH - 60 ? toc.filter((t) => t.level === 1) : toc;
  for (const t of lines) {
    const indent = t.level === 2 ? 18 : 0, size = t.level === 1 ? 11.5 : 10.5;
    if (t.level === 1) y += 5;
    doc.font(t.level === 1 ? "B" : "R").fontSize(size).fillColor(c(INK));
    const label = doc.widthOfString(t.t) > W - indent - 50 ? t.t.slice(0, 70) + "…" : t.t;
    doc.text(label, M + indent, y, { lineBreak: false });
    const lx = M + indent + doc.widthOfString(label) + 6;
    doc.font("R").text(String(t.page), M, y, { width: W, align: "right", lineBreak: false });
    const rx = M + W - doc.widthOfString(String(t.page)) - 6;
    if (rx > lx) doc.moveTo(lx, y + size * 0.78).lineTo(rx, y + size * 0.78).lineWidth(0.5).dash(1, { space: 2.5 }).strokeColor(c(MUTED)).stroke().undash();
    doc.goTo(M, y - 2, W, size + 6, t.dest);
    y += 21;
  }

  // Running header and footer on every page after the cover.
  for (let i = 1; i < total; i++) {
    doc.switchToPage(i);
    doc.page.margins.top = 0; doc.page.margins.bottom = 0;
    doc.font("R").fontSize(8.5).fillColor(c(MUTED));
    doc.text(m.kase.title, M, 40, { width: W * 0.68, lineBreak: false, ellipsis: true });
    doc.text(`Dispute pack, version ${versionNo}`, M, 40, { width: W, align: "right", lineBreak: false });
    doc.moveTo(M, 54).lineTo(M + W, 54).lineWidth(0.5).strokeColor(c(RULE)).stroke();
    doc.moveTo(M, PH - 52).lineTo(M + W, PH - 52).lineWidth(0.5).strokeColor(c(RULE)).stroke();
    if (m.kase.reference) doc.text(`Reference ${m.kase.reference}`, M, PH - 44, { width: W * 0.6, lineBreak: false });
    doc.text(`Page ${i + 1} of ${total}`, M, PH - 44, { width: W, align: "right", lineBreak: false });
  }
  doc.end();
  await new Promise((res) => out.on("finish", res));
}

/* ------------------------------------------------------------------ issue */

export async function issuePack(caseId: number, userId: number) {
  const versionNo = (get("SELECT MAX(version_no) m FROM packs WHERE case_id=?", caseId)?.m || 0) + 1;
  const m = buildPackModel(caseId, versionNo);
  const { blockers } = packCheck(caseId);
  if (blockers.length) fail(409, `This pack cannot be issued yet. ${blockers.slice(0, 5).map((b) => `${b.ref}: ${b.message}`).join(" ")}`);
  // Exhibits show the cited PDF page, which pdftoppm renders from a file on this machine.
  for (const d of m.docs.values()) if (d?.kind === "pdf" && d.file_path) d.local = await localPath(d.file_path);
  // An area of a page image is shown as the area itself, cut from the original file.
  for (const e of m.exhibits) {
    const d = e.location.region && m.docs.get(e.document_id);
    if (!d?.file_path) continue;
    const file = await areaFile(d.id, d.file_path, d.kind, e.location.page, e.location.region).catch(() => null);
    if (file) e.crop = fs.readFileSync(file);
  }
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
