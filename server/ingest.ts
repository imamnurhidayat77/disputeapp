import "./pdftools.ts";
import { HttpError } from "./errors.ts";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { simpleParser } from "mailparser";
import { FILES_DIR, run, get, J } from "./db.ts";

export type Page = { n: number; label: string; text: string; meta?: any };
export type Library = "correspondence" | "contracts" | "legal" | "reports" | "financial";

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

function storeFile(caseId: number, name: string, buf: Buffer) {
  const dir = path.join(FILES_DIR, String(caseId));
  fs.mkdirSync(dir, { recursive: true });
  const safe = name.replace(/[^\w.\-]+/g, "_");
  const fp = path.join(dir, `${Date.now()}_${crypto.randomBytes(3).toString("hex")}_${safe}`);
  fs.writeFileSync(fp, buf);
  return fp;
}

export function pdfPages(file: string): Page[] {
  const out = execFileSync("pdftotext", ["-enc", "UTF-8", file, "-"], { maxBuffer: 64 * 1024 * 1024 }).toString("utf8");
  const parts = out.split("\f");
  if (parts.length && parts[parts.length - 1].trim() === "") parts.pop();
  return parts.map((t, i) => ({ n: i + 1, label: `Page ${i + 1}`, text: t.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").trimEnd() }));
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

export function parseCsv(text: string): string[][] {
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
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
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
      doc_date, parties, sender, recipients, subject, message_id, thread_id, in_reply_to, pages, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    c.caseId, c.library, f.title, f.kind, f.file_path ?? null, f.mime ?? null, f.sha256 ?? null, v.group, v.no,
    c.versionLabel || (v.no > 1 ? `v${v.no}` : "v1"), f.parent_id ?? null, f.doc_date ?? c.docDate ?? null,
    JSON.stringify(f.parties ?? c.parties ?? []), f.sender ?? null, f.recipients ?? null, f.subject ?? null,
    f.message_id ?? null, f.thread_id ?? null, f.in_reply_to ?? null, JSON.stringify(f.pages ?? []), c.userId,
  );
  if (!v.group) run("UPDATE documents SET version_group=? WHERE id=?", r.id, r.id);
  return r.id;
}

const addrText = (a: any) => (a ? (Array.isArray(a) ? a : [a]).flatMap((x: any) => x.value.map((v: any) => (v.name ? `${v.name} <${v.address}>` : v.address))).join(", ") : "");
const addrNames = (a: any): string[] =>
  a ? (Array.isArray(a) ? a : [a]).flatMap((x: any) => x.value.map((v: any) => v.name || v.address)) : [];

export async function ingestFile(c: Common, originalName: string, buf: Buffer, mime: string): Promise<number> {
  const ext = path.extname(originalName).toLowerCase();
  const fp = storeFile(c.caseId, originalName, buf);
  const base = { file_path: fp, mime, sha256: sha(buf) };

  if (ext === ".eml" || mime === "message/rfc822") {
    const m = await simpleParser(buf);
    const refs = (Array.isArray(m.references) ? m.references : m.references ? [m.references] : []) as string[];
    const thread = refs[0] || m.inReplyTo || m.messageId || null;
    const header = `From: ${addrText(m.from)}\nTo: ${addrText(m.to)}${m.cc ? `\nCc: ${addrText(m.cc)}` : ""}\nDate: ${m.date?.toISOString() ?? ""}\nSubject: ${m.subject ?? ""}`;
    const body = (m.text || "").replace(/\r/g, "").trimEnd();
    const id = insertDoc(c, {
      ...base, mime: "message/rfc822", kind: "email", title: c.title || m.subject || originalName,
      doc_date: m.date ? m.date.toISOString().slice(0, 10) : undefined,
      parties: [...new Set([...addrNames(m.from), ...addrNames(m.to), ...addrNames(m.cc)])],
      sender: addrText(m.from), recipients: [addrText(m.to), addrText(m.cc)].filter(Boolean).join("; "),
      subject: m.subject, message_id: m.messageId, thread_id: thread, in_reply_to: m.inReplyTo,
      pages: [
        { n: 1, label: "Message header", text: header, meta: { part: "header", message_id: m.messageId } },
        { n: 2, label: "Message body", text: body, meta: { part: "body", message_id: m.messageId } },
      ],
    });
    for (const a of m.attachments || []) {
      await ingestFile({ ...c, title: `${a.filename || "attachment"} (attachment to: ${m.subject ?? ""})`, versionOf: null }, a.filename || "attachment.bin", a.content, a.contentType)
        .then((aid) => run("UPDATE documents SET parent_id=?, thread_id=?, sender=?, doc_date=COALESCE(doc_date, ?) WHERE id=?", id, thread, addrText(m.from), m.date?.toISOString().slice(0, 10) ?? null, aid));
    }
    return id;
  }
  if (ext === ".pdf" || mime === "application/pdf") {
    return insertDoc(c, { ...base, mime: "application/pdf", kind: "pdf", title: c.title || originalName, pages: pdfPages(fp) });
  }
  if (ext === ".csv" || mime === "text/csv") {
    const rows = parseCsv(buf.toString("utf8"));
    const [head, ...data] = rows;
    const text = rows.map((r) => r.join(" | ")).join("\n");
    const id = insertDoc(c, { ...base, mime: "text/csv", kind: "csv", title: c.title || originalName, pages: [{ n: 1, label: "Table", text, meta: { header: head } }] });
    const h = head.map((x) => x.trim().toLowerCase());
    const col = (n: string) => h.indexOf(n);
    if (col("date") >= 0 && col("amount") >= 0) {
      data.forEach((r, i) => {
        run("INSERT INTO transactions (case_id, document_id, row_no, tx_date, reference, description, category, amount) VALUES (?,?,?,?,?,?,?,?)",
          c.caseId, id, i + 2, r[col("date")], r[col("reference")] ?? "", r[col("description")] ?? "", (r[col("category")] ?? "uncategorised").trim(), Number(r[col("amount")]));
      });
    }
    return id;
  }
  if (/^image\//.test(mime) || [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(ext)) {
    return insertDoc(c, { ...base, kind: "image", title: c.title || originalName, pages: [{ n: 1, label: "Image", text: "" }] });
  }
  // plain text / markdown / anything else readable
  const text = buf.toString("utf8").replace(/\r/g, "");
  return insertDoc(c, { ...base, mime: mime || "text/plain", kind: "text", title: c.title || originalName, pages: [{ n: 1, label: "Text", text }] });
}

export function docPages(docId: number): Page[] {
  return J(get("SELECT pages FROM documents WHERE id=?", docId)?.pages, []);
}
