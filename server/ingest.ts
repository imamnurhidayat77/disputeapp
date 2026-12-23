import "./pdftools.ts";
import { HttpError } from "./errors.ts";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { simpleParser } from "mailparser";
import { convert } from "html-to-text";
import MsgReaderModule from "@kenjiuno/msgreader";
import { run, get, J, tx } from "./db.ts";
import { saveBlob, deleteBlob } from "./storage.ts";
import { unzip, looksLikeZip, ZIP_LIMITS } from "./unzip.ts";
import { markForOcr, startOcr } from "./ocr.ts";
import { warmTurns } from "./thumbs.ts";
import { forwardFields, outerHop } from "./forward.ts";
import { readLedger, type LedgerRow } from "./ledger.ts";
import { officePages } from "./office.ts";

export type Page = { n: number; label: string; text: string; meta?: any };
export type Library = "correspondence" | "contracts" | "legal" | "reports" | "financial";

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

async function storeFile(caseId: number, name: string, buf: Buffer) {
  const safe = name.replace(/[^\w.\-]+/g, "_");
  const key = `files/${caseId}/${Date.now()}_${crypto.randomBytes(3).toString("hex")}_${safe}`;
  await saveBlob(key, buf);
  return key;
}

// A line that is only an amount, number or percentage ("1,273,536.00", "- 204,481.00", "70%").
const NUMBER_LINE = /^[\s$(-]*\d[\d,.]*%?\)?[\s-]*$/;
/** A page laid out as a table: plain extraction lists its labels and its amounts apart, in separate runs of lines. */
export function tableLike(text: string) {
  const lines = text.split("\n").filter((l) => l.trim());
  const numbers = lines.filter((l) => NUMBER_LINE.test(l)).length;
  return numbers >= 6 && numbers / lines.length >= 0.25;
}

/**
 * The layout text really is a table: most amounts now sit on a row after their label, and no line runs far wider
 * than a page (maps scatter house numbers across the sheet and come out as long runs of spaces).
 */
export function rowsJoined(plain: string, layout: string) {
  const lines = layout.split("\n");
  if (!layout.trim() || lines.some((l) => l.length > 160)) return false;
  const joined = lines.filter((l) => /[A-Za-z][^\n]*? {2,}[-$(]?\s*\d[\d,.]*%?/.test(l)).length;
  const numbers = plain.split("\n").filter((l) => NUMBER_LINE.test(l)).length;
  return joined >= 4 && joined >= numbers * 0.3;
}

/** The text of every page of a PDF; with layout, each row of a table stays on one line (pdftotext -layout). */
export function pdfText(file: string, layout = false): string[] {
  const out = execFileSync("pdftotext", [...(layout ? ["-layout"] : []), "-enc", "UTF-8", file, "-"], { maxBuffer: 64 * 1024 * 1024 }).toString("utf8");
  const parts = out.split("\f");
  if (parts.length && parts[parts.length - 1].trim() === "") parts.pop();
  return parts.map((t) => t.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").trimEnd());
}

/**
 * Table pages take the layout text and are marked meta.layout = "table" (shown in a fixed-width font).
 * Only those pages: on ordinary text the layout mode would interleave columns and pad lines with spaces.
 */
export function useTableLayout(pages: Page[], layout: string[] | null, skip: Set<number> = new Set()): number {
  if (!layout || layout.length !== pages.length) return 0;
  let n = 0;
  pages.forEach((p, i) => {
    if (skip.has(p.n) || p.meta?.ocr || p.meta?.layout === "table" || !tableLike(p.text) || !rowsJoined(p.text, layout[i])) return;
    p.text = layout[i];
    p.meta = { ...p.meta, layout: "table" };
    n++;
  });
  return n;
}

export function pdfPages(file: string): Page[] {
  const pages: Page[] = pdfText(file).map((text, i) => ({ n: i + 1, label: `Page ${i + 1}`, text }));
  if (pages.some((p) => tableLike(p.text))) { try { useTableLayout(pages, pdfText(file, true)); } catch { /* plain text stays */ } }
  return pages;
}

/** Find the clause number governing a character offset on a page (scans back across earlier pages). */
export function clauseAt(pages: Page[], pageIdx: number, offset: number): string | null {
  const re = /^\s*(?:clause\s+)?(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+[A-Z(]/gim;
  for (let p = pageIdx; p >= 0; p--) {
    const text = p === pageIdx ? pages[p].text.slice(0, offset + 1) : pages[p].text;
    let last: string | null = null;
    for (const m of text.matchAll(re)) last = m[1];
    if (last) return last;
  }
  return null;
}

export function parseCsv(text: string, keepBlank = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
    else if (c !== "\r") cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return keepBlank ? rows : rows.filter((r) => r.some((x) => x.trim() !== ""));
}

type Common = { caseId: number; library: Library; userId: number; title?: string; versionOf?: number | null; versionLabel?: string; docDate?: string; parties?: string[] };

function nextVersion(versionOf?: number | null) {
  if (!versionOf) return { group: null as number | null, no: 1 };
  const base = get("SELECT id, version_group FROM documents WHERE id=?", versionOf);
  if (!base) throw new HttpError(404, "Document to version not found");
  const group = base.version_group || base.id;
  const max = get("SELECT MAX(version_no) m FROM documents WHERE version_group=? OR id=?", group, group).m || 1;
  return { group, no: max + 1 };
}

function insertDoc(c: Common, f: Record<string, any>) {
  const v = nextVersion(c.versionOf);
  const r = run(
    `INSERT INTO documents (case_id, library, title, kind, file_path, mime, sha256, version_group, version_no, version_label, parent_id,
      doc_date, parties, sender, recipients, subject, message_id, thread_id, in_reply_to, pages, created_by, from_zip, forwarded, size, zip_name)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    c.caseId, c.library, f.title, f.kind, f.file_path ?? null, f.mime ?? null, f.sha256 ?? null, v.group, v.no,
    c.versionLabel || (v.no > 1 ? `v${v.no}` : "v1"), f.parent_id ?? null, f.doc_date ?? c.docDate ?? null,
    JSON.stringify(f.parties ?? c.parties ?? []), f.sender ?? null, f.recipients ?? null, f.subject ?? null,
    f.message_id ?? null, f.thread_id ?? null, f.in_reply_to ?? null, JSON.stringify(f.pages ?? []), c.userId, f.from_zip ?? null,
    f.kind === "email" ? f.forwarded ?? "" : null, f.size ?? null, f.zip_name ?? null,
  );
  if (!v.group) run("UPDATE documents SET version_group=? WHERE id=?", r.id, r.id);
  // Which way up each page stands is worked out now, in the background, so the viewer can size and draw the pages
  // straight away when the document is first opened.
  if (f.kind === "pdf" && f.file_path) warmTurns(r.id, f.file_path, (f.pages ?? []).length);
  return r.id;
}

const addrText = (a: any) => (a ? (Array.isArray(a) ? a : [a]).flatMap((x: any) => x.value.map((v: any) => (v.name ? `${v.name} <${v.address}>` : v.address))).join(", ") : "");
const addrNames = (a: any): string[] =>
  a ? (Array.isArray(a) ? a : [a]).flatMap((x: any) => x.value.map((v: any) => v.name || v.address)) : [];

// RFC 5322 obsolete zone names, in minutes from UTC.
const ZONES: Record<string, number> = { UT: 0, UTC: 0, GMT: 0, Z: 0, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420 };
const pad = (n: number) => String(n).padStart(2, "0");

/** When an email was sent, as the sender's own clock showed it (from the Date header), with its zone.
 *  The day an email was sent is the sender's local day: a Friday morning email in Auckland is not a Thursday one. */
export function senderTime(raw?: string | null): { at: Date; day: string; text: string } | null {
  const v = (raw || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  const at = new Date(v);
  if (!v || isNaN(+at)) return null;
  const num = v.match(/([+-])(\d{2}):?(\d{2})$/);
  const name = v.match(/\b([A-Z]{1,3})$/)?.[1];
  const off = num ? (num[1] === "-" ? -1 : 1) * (Number(num[2]) * 60 + Number(num[3])) : name && name in ZONES ? ZONES[name] : null;
  if (off === null) return { at, day: at.toISOString().slice(0, 10), text: `${at.toISOString().slice(0, 19).replace("T", " ")} UTC (sender's time zone not given)` };
  const local = new Date(at.getTime() + off * 60_000).toISOString();
  const zone = `${off < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  return { at, day: local.slice(0, 10), text: `${local.slice(0, 10)} ${local.slice(11, 19)} ${zone}` };
}

/** One email, whatever file it came from. */
type Mail = {
  subject?: string; sent: ReturnType<typeof senderTime>; messageId?: string; inReplyTo?: string; references: string[];
  from: string; to: string; cc: string; names: string[]; text: string;
  attachments: { filename: string; content: Buffer; contentType: string }[];
};

/** Plain-text email bodies made from HTML show each link as "text <url>". At import (only: stored text is never rewritten,
 *  so saved evidence keeps its offsets) a <url> or <mailto:x> that repeats the text next to it is dropped, and any other
 *  is shown without the angle brackets. */
/**
 * Body text for an email that has HTML but no plain-text part: paragraphs, line breaks, lists and links
 * are kept, tags, styles, scripts and images are dropped. Links come out as "text <url>", which
 * tidyLinks then shortens like the ones mail clients write. Bad HTML gives "" rather than failing the import.
 */
export function htmlText(html: string): string {
  const keepCase = { options: { uppercase: false } };
  // Thousands of tags inside one another take the converter half a minute, and nobody writes that: keep the words only.
  let depth = 0, deepest = 0;
  for (const m of html.matchAll(/<(\/?)(?!(?:br|img|hr|meta|link|input|col|wbr|area|base|p|li|td|tr|th|dt|dd|o:p)\b)[a-z][\w:-]*/gi)) deepest = Math.max(deepest, (depth += m[1] ? -1 : 1));
  if (deepest > 2000) return html.replace(/<(style|script)\b[^]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/[ \t]+/g, " ").trim();
  try {
    return convert(html, {
      wordwrap: false,
      limits: { maxInputLength: 2_000_000, maxDepth: 200 },
      selectors: [
        { selector: "a", options: { linkBrackets: ["<", ">"], hideLinkIfSameAsText: true } },
        { selector: "img", format: "skip" },
        ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({ selector, ...keepCase })),
        { selector: "table", format: "dataTable", options: { uppercaseHeaderCells: false } },
      ],
    })
      // A mail link whose text is its own address: html-to-text drops "mailto:", so it cannot see the repeat.
      .replace(/([^\s<>]+@[^\s<>]+) <\1>/g, "$1")
      .replace(/\n{3,}/g, "\n\n").trim();
  } catch {
    return "";
  }
}

/**
 * Email bodies, above all forwards from Outlook, carry runs of empty paragraphs (often a lone &nbsp;).
 * Lines holding only spaces become empty, trailing spaces go, and two or more blank lines become one.
 * Used at import only: stored text is never rewritten (older emails are tidied on screen, see PageText).
 */
export function tidyBody(text: string): string {
  return text.replace(/[ \t\u00a0\u200b\u200c\u200d\ufeff]+$/gm, "").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "").trimEnd();
}

export function tidyLinks(text: string): string {
  const bare = (s: string) => s.trim().toLowerCase().replace(/^mailto:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");
  const word = (s?: string) => (s ? bare(s.replace(/^[("'\[]+|[)"'\].,;:|]+$/g, "")) : "");
  let out = "", last = 0;
  for (const m of text.matchAll(/<(mailto:[^<>\n]+|https?:\/\/[^\s<>]+)>/gi)) {
    const before = text.slice(last, m.index), end = m.index! + m[0].length, target = bare(m[1]);
    const after = text.slice(end);
    if (target && word(before.match(/(\S+)\s*$/)?.[1]) === target) {
      // "www.site.nz <http://www.site.nz>" and "a@b.nz <mailto:a@b.nz>": keep the visible text only.
      out += before.replace(/[ \t]+$/, ""); last = end; continue;
    }
    if (target && /^mailto:/i.test(m[1]) && word(after.match(/^\s*(\S+)/)?.[1]) === target) {
      // "<mailto:a@b.nz> a@b.nz": the address follows, so drop the link and the space before it.
      out += before; last = end + after.match(/^\s*/)![0].length; continue;
    }
    out += before + m[1].trim(); last = end;
  }
  return out + text.slice(last);
}

function fromEml(m: any): Mail {
  const dateLine = (m.headerLines || []).find((h: any) => h.key === "date")?.line?.replace(/^date:\s*/i, "");
  return {
    subject: m.subject, sent: senderTime(dateLine) ?? (m.date ? senderTime(m.date.toUTCString()) : null), messageId: m.messageId, inReplyTo: m.inReplyTo,
    references: (Array.isArray(m.references) ? m.references : m.references ? [m.references] : []) as string[],
    from: addrText(m.from), to: addrText(m.to), cc: addrText(m.cc),
    names: [...addrNames(m.from), ...addrNames(m.to), ...addrNames(m.cc)],
    text: m.text?.trim() ? m.text : typeof m.html === "string" ? htmlText(m.html) : "",
    // Inline images (a Content-ID the HTML body points to: logos, signatures) are left out, as for .msg.
    attachments: (m.attachments || []).filter((a: any) => !(a.cid && typeof m.html === "string" && m.html.includes(`cid:${a.cid}`)))
      .map((a: any) => ({ filename: a.filename || "attachment.bin", content: a.content, contentType: a.contentType })),
  };
}

// The package is CommonJS: under ESM its class arrives as .default.
const MsgReader: any = (MsgReaderModule as any).default ?? MsgReaderModule;
const person = (name?: string, email?: string) => (name && email && name !== email ? `${name} <${email}>` : email || name || "");
const header = (h: string | undefined, key: string) => h?.match(new RegExp(`^${key}:\\s*(.+(?:\\r?\\n[ \\t].+)*)`, "im"))?.[1].replace(/\r?\n[ \t]+/g, " ").trim();

function fromMsg(buf: Buffer, name: string): Mail {
  let r: any, d: any;
  try {
    // Hand the reader its own ArrayBuffer: a small Node Buffer is a view into a shared pool.
    r = new MsgReader(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    d = r.getFileData();
  } catch {
    throw new HttpError(400, `${name} is not an Outlook email that can be read. Save it as .eml or PDF and try again.`);
  }
  if (d?.error) throw new HttpError(400, `${name} is not an Outlook email that can be read. Save it as .eml or PDF and try again.`);
  const recips = (d.recipients || []) as any[];
  const list = (t: string) => recips.filter((x) => (x.recipType || "to") === t).map((x) => person(x.name, x.smtpAddress || x.email)).join(", ");
  const h: string | undefined = d.headers;
  // The transport headers keep the sender's zone; Outlook's own times are UTC only.
  const utc = senderTime(d.clientSubmitTime || d.messageDeliveryTime);
  const sent = senderTime(header(h, "Date")) ?? (utc && { ...utc, text: utc.text.replace(/ \+00:00$/, " UTC (the sender's time zone is not in this file)") });
  const attachments: Mail["attachments"] = [];
  for (const a of (d.attachments || []) as any[]) {
    // Embedded emails and hidden inline images (signatures, logos) are left out.
    if (a.innerMsgContent || a.attachmentHidden) continue;
    const got = r.getAttachment(a);
    if (!got?.content?.length) continue;
    attachments.push({ filename: got.fileName || a.fileName || "attachment.bin", content: Buffer.from(got.content), contentType: a.attachMimeTag || "application/octet-stream" });
  }
  const refs = header(h, "References")?.split(/\s+/).filter(Boolean) ?? [];
  return {
    subject: d.subject, sent,
    messageId: d.messageId || header(h, "Message-ID"), inReplyTo: d.inReplyToId || header(h, "In-Reply-To"), references: refs,
    from: person(d.senderName, d.senderSmtpAddress || d.senderEmail), to: list("to"), cc: list("cc"),
    names: [d.senderName || d.senderSmtpAddress || d.senderEmail, ...recips.map((x) => x.name || x.smtpAddress || x.email)].filter(Boolean),
    text: d.body?.trim() ? d.body : htmlText(d.bodyHtml || (d.html ? Buffer.from(d.html).toString("utf8") : "")),
    attachments,
  };
}

/** A file read and checked, ready to store. Nothing is written until every file in the batch is ready. */
type Prepared = {
  name: string; buf: Buffer; sha256: string; library: Library;
  doc: Record<string, any>;            // documents row, without file, case, version or parent
  rows?: LedgerRow[];                  // ledger rows of a CSV
  children: Prepared[];                // email attachments
  zipOf?: Prepared;                    // the zip attachment this file was unpacked from
  unpacked?: { name: string; files: number }[]; // zip attachments unpacked on import
};

async function prepareEmail(name: string, buf: Buffer, mime: string, m: Mail, library: Library, title?: string, unpackZips = false): Promise<Prepared> {
  const thread = m.references[0] || m.inReplyTo || m.messageId || null;
  const head = `From: ${m.from}\nTo: ${m.to}${m.cc ? `\nCc: ${m.cc}` : ""}\nDate: ${m.sent?.text ?? ""}\nSubject: ${m.subject ?? ""}`;
  const bodyText = tidyBody(tidyLinks(m.text.replace(/\r/g, "")));
  // A forward takes its sender, recipients, date and subject from the original email inside it.
  const outer = { sender: m.from, recipients: [m.to, m.cc].filter(Boolean).join("; "), doc_date: m.sent?.day ?? null, subject: m.subject ?? "", parties: [...new Set(m.names)] };
  const fwd = forwardFields(outerHop(head), bodyText, outer);
  const sender = fwd.sender ?? m.from;
  const day = fwd.doc_date ?? m.sent?.day;
  const children: Prepared[] = [];
  const unpacked: { name: string; files: number }[] = [];
  const budget = { used: 0 };   // all of one email's zips together stay within the zip limit
  for (const a of m.attachments) {
    // The title is the file name; the document page links back to its email ("Attached to").
    const child = await prepareFile(a.filename, a.content, a.contentType, library, a.filename, true);
    Object.assign(child.doc, { thread_id: thread, sender, doc_date: child.doc.doc_date ?? day ?? null });
    children.push(child);
    if (!unpackZips || !/\.zip$/i.test(a.filename) || !looksLikeZip(a.content)) continue;
    const files = await unpackOnImport(a.filename, a.content, library, ZIP_LIMITS.total - budget.used);
    if (!files) continue;
    for (const f of files) {
      Object.assign(f.doc, { thread_id: thread, sender, doc_date: f.doc.doc_date ?? day ?? null });
      f.zipOf = child;
    }
    budget.used += files.reduce((n, f) => n + f.buf.length, 0);
    children.push(...files);
    unpacked.push({ name: a.filename, files: files.length });
  }
  return {
    name, buf, sha256: sha(buf), library, children, unpacked: unpacked.length ? unpacked : undefined,
    doc: {
      mime, kind: "email", title: title || m.subject || name, ...outer, ...fwd, doc_date: day,
      message_id: m.messageId, thread_id: thread, in_reply_to: m.inReplyTo,
      pages: [
        { n: 1, label: "Message header", text: head, meta: { part: "header", message_id: m.messageId } },
        { n: 2, label: "Message body", text: bodyText, meta: { part: "body", message_id: m.messageId } },
      ],
    },
  };
}

/** Reads one file into pages and fields. Writes nothing; throws HttpError when the file cannot be read. */
/**
 * A zip attached to an email imported on its own is unpacked straight away when it needs no password.
 * Its files become attachments of the email (not opened further: no zip in them is unpacked). A zip
 * with a password, over the limits, damaged, or holding a file that cannot be read is left as it is:
 * the email still comes in, and the zip page offers "Unpack zip" with the reason.
 */
async function unpackOnImport(name: string, buf: Buffer, library: Library, room: number): Promise<Prepared[] | null> {
  try {
    const z = await unzip(name, buf, { reject: () => null });
    if (!z.files.length || z.files.reduce((n, f) => n + f.buf.length, 0) > room) return null;
    const out: Prepared[] = [];
    for (const f of z.files) out.push(await prepareFile(f.name, f.buf, mimeFor(f.name), library, f.name, true));
    return out;
  } catch {
    return null;
  }
}

async function prepareFile(name: string, buf: Buffer, mime: string, library: Library, title?: string, attachment = false, unpackZips = false): Promise<Prepared> {
  const ext = path.extname(name).toLowerCase();
  const base = { name, buf, sha256: sha(buf), library, children: [] as Prepared[] };
  if (ext === ".eml" || mime === "message/rfc822") return prepareEmail(name, buf, "message/rfc822", fromEml(await simpleParser(buf, { keepCidLinks: true, skipHtmlToText: true })), library, title, unpackZips);
  // Outlook "drag the email out" files (classic Outlook on Windows saves .msg).
  if (ext === ".msg" || mime === "application/vnd.ms-outlook") return prepareEmail(name, buf, "application/vnd.ms-outlook", fromMsg(buf, name), library, title, unpackZips);
  if (ext === ".pdf" || mime === "application/pdf") {
    // pdftotext needs a real file: a private temporary one, removed straight after.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ingest-"));
    try {
      const file = path.join(dir, "in.pdf");
      fs.writeFileSync(file, buf);
      let pages: Page[];
      try { pages = markForOcr(pdfPages(file)); } catch { throw new HttpError(400, `${name} is not a PDF that can be read. Save it again as PDF and try again.`); }
      return { ...base, doc: { mime: "application/pdf", kind: "pdf", title: title || name, pages } };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  if (ext === ".csv" || mime === "text/csv") {
    const all = parseCsv(buf.toString("utf8"));
    let ledger: ReturnType<typeof readLedger> = { head: all[0] ?? [], rows: [] };
    // An email attachment may be any CSV: it is kept as a document even when it is not a ledger.
    try { ledger = readLedger(name, parseCsv(buf.toString("utf8"), true)); } catch (e) { if (!attachment) throw e; }
    return { ...base, rows: ledger.rows, doc: { mime: "text/csv", kind: "csv", title: title || name, pages: [{ n: 1, label: "Table", text: all.map((r) => r.join(" | ")).join("\n"), meta: { header: ledger.head } }] } };
  }
  if (/^image\//.test(mime) || [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(ext)) {
    return { ...base, doc: { mime, kind: "image", title: title || name, pages: [{ n: 1, label: "Image", text: "" }] } };
  }
  if (ext === ".docx" || ext === ".xlsx") {
    // An attachment that cannot be read (a password, damage) is still kept with its email, as the original only.
    const pages = await officePages(name, buf).catch((e) => { if (attachment) return null; throw e; });
    if (pages) return { ...base, doc: { mime: mimeFor(name), kind: "text", title: title || name, pages } };
  }
  // Uploads are limited to readable types; an email attachment may be anything (an older Word file, a zip).
  // Keep such a file, linked to its email, but do not show its bytes as text.
  const readable = [".txt", ".md", ".log"].includes(ext) || /^text\//.test(mime) || (!attachment && !ext);
  const text = readable ? buf.toString("utf8").replace(/\r/g, "") : "This file type cannot be shown here. Use Open original to read it.";
  return { ...base, doc: { mime: mime || "application/octet-stream", kind: "text", title: title || name, pages: [{ n: 1, label: readable ? "Text" : "Original file only", text }] } };
}

export type Upload = { name: string; buf: Buffer; mime: string; library: Library; fromZip?: boolean; zipName?: string };

/** The file types each library takes (the same lists as the import picker). */
export const LIBRARY_TYPES: Record<Library, string[]> = {
  correspondence: [".eml", ".msg", ".pdf", ".docx", ".txt"], contracts: [".pdf", ".docx", ".txt"], legal: [".pdf", ".docx", ".txt"],
  reports: [".pdf", ".docx", ".xlsx", ".txt", ".png", ".jpg", ".jpeg"], financial: [".csv", ".xlsx", ".pdf", ".docx", ".txt"],
};
const MIME: Record<string, string> = {
  ".eml": "message/rfc822", ".msg": "application/vnd.ms-outlook", ".pdf": "application/pdf", ".txt": "text/plain",
  ".csv": "text/csv", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
/** The type of a file taken out of a zip, from its name (a zip has no content types). */
export const mimeFor = (name: string) => MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
/** An email that files are being added to as attachments (a zip attachment being unpacked). */
export type AttachTo = { id: number; thread_id: string | null; sender: string | null; doc_date: string | null; fromZip: number };
export type Skipped = { name: string; reason: string };

/**
 * Imports a batch of files as one step: every file is read and checked first, and nothing is
 * stored unless all of them can be. A file already in the case (same SHA-256) is skipped, unless it comes in as a new version.
 */
export async function ingestFiles(c: Common, uploads: Upload[], attachTo?: AttachTo): Promise<{ ids: number[]; skipped: Skipped[]; unpacked: { name: string; files: number }[]; ledgers: { name: string; rows: number; total: number }[] }> {
  const ready: Prepared[] = [];
  const skipped: Skipped[] = [];
  const seen = new Set<string>();
  for (const u of uploads) {
    // Added to an email, a file is an attachment like the email's own: titled by its file name, any type kept.
    const p = attachTo
      ? await prepareFile(u.name, u.buf, u.mime, u.library, u.name, true)
      // Only an email imported on its own has its zip attachments unpacked: one taken out of a zip does not,
      // so a zip is never opened inside another.
      : await prepareFile(u.name, u.buf, u.mime, u.library, uploads.length === 1 ? c.title : undefined, false, !u.fromZip);
    if (u.zipName) p.doc.zip_name = u.zipName;
    if (attachTo) Object.assign(p.doc, { thread_id: attachTo.thread_id, sender: attachTo.sender, doc_date: p.doc.doc_date ?? attachTo.doc_date, from_zip: attachTo.fromZip });
    if (!attachTo && (p.doc.kind === "email" || !c.versionOf)) {
      // A document deleted forever (its file removed) no longer counts, so it can be imported again.
      const dup = seen.has(p.sha256) ? { deleted_at: null, title: "" } : get("SELECT title, deleted_at FROM documents WHERE case_id=? AND sha256=? AND parent_id IS NULL AND NOT (deleted_at IS NOT NULL AND file_path IS NULL) ORDER BY deleted_at IS NOT NULL LIMIT 1", c.caseId, p.sha256);
      if (dup) {
        skipped.push({ name: u.name, reason: seen.has(p.sha256) ? "a copy of another file in this import" : dup.deleted_at ? `already in this case, in the Trash ("${dup.title}"): restore it from the Trash, or delete it forever there and import it again` : `already in this case ("${dup.title}")` });
        continue;
      }
      seen.add(p.sha256);
    }
    ready.push(p);
  }
  // Store the files, then write every row in one transaction. If anything fails, remove what was stored.
  const stored: string[] = [];
  const keys = new Map<Prepared, string>();
  try {
    const store = async (p: Prepared) => {
      const key = await storeFile(c.caseId, p.name, p.buf);
      stored.push(key); keys.set(p, key);
      for (const ch of p.children) await store(ch);
    };
    for (const p of ready) await store(p);
    const ids = tx(() => {
      const written = new Map<Prepared, number>();   // a zip is written before the files unpacked from it
      const write = (p: Prepared, cc: Common, parent: number | null): number => {
        const id = insertDoc({ ...cc, library: p.library }, { ...p.doc, file_path: keys.get(p), sha256: p.sha256, size: p.buf.length, parent_id: parent,
          from_zip: p.zipOf ? written.get(p.zipOf) : p.doc.from_zip });
        written.set(p, id);
        for (const r of p.rows ?? [])
          run("INSERT INTO transactions (case_id, document_id, row_no, tx_date, reference, description, category, amount) VALUES (?,?,?,?,?,?,?,?)",
            c.caseId, id, r.row, r.date, r.reference, r.description, r.category, r.amount);
        for (const ch of p.children) write(ch, { ...cc, versionOf: null, versionLabel: undefined }, id);
        return id;
      };
      return ready.map((p) => write(p, c, attachTo?.id ?? null));
    });
    startOcr();   // scanned pages are read in the background
    return { ids, skipped, unpacked: ready.flatMap((p) => p.unpacked ?? []),
      // What was read from each ledger, so the person can compare it with the file they have.
      ledgers: ready.filter((p) => p.rows?.length).map((p) => ({ name: p.name, rows: p.rows!.length, total: p.rows!.reduce((n, r) => n + r.amount, 0) })) };
  } catch (e) {
    for (const k of stored) await deleteBlob(k).catch(() => {});
    throw e;
  }
}

/** One file on its own (the sample case). */
export async function ingestFile(c: Common, originalName: string, buf: Buffer, mime: string): Promise<number> {
  const r = await ingestFiles(c, [{ name: originalName, buf, mime, library: c.library }]);
  if (!r.ids.length) throw new HttpError(400, `${originalName} is already in this case.`);
  return r.ids[0];
}

export function docPages(docId: number): Page[] {
  return J(get("SELECT pages FROM documents WHERE id=?", docId)?.pages, []);
}
