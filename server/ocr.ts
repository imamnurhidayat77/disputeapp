// Reads the text of scanned PDF pages (pages with no text layer) with tesseract, after import and in the
// background: OCR takes seconds a page, longer than the proxy in front of the server waits for an answer.
// A page waiting for OCR carries meta.ocr = "pending"; when read it becomes "done" (text found) or "none";
// past OCR_MAX_PAGES it is "skipped".
// Only empty pages are written, so offsets of evidence and marks on other pages never move.
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "./pdftools.ts";
import { all, get, run, J, audit } from "./db.ts";
import { localPath } from "./storage.ts";
import type { Page } from "./ingest.ts";

const exec = promisify(execFile);
// A long scan is read up to this many pages; the rest keep the "no text" note and the link to the original.
export const OCR_MAX_PAGES = 300;

let available: boolean | undefined;
/** Whether tesseract is installed (checked once). Without it, scanned pages simply keep the "no text" note. */
export function ocrAvailable(): boolean {
  if (available === undefined) {
    try { execFileSync("tesseract", ["--version"], { stdio: "ignore" }); available = true; } catch { available = false; }
  }
  return available;
}

/** Marks the empty pages of a freshly read PDF for OCR (up to OCR_MAX_PAGES). */
export function markForOcr(pages: Page[]): Page[] {
  if (!ocrAvailable()) return pages;
  let n = 0;
  for (const p of pages) if (!p.text.trim()) p.meta = { ...p.meta, ocr: n++ < OCR_MAX_PAGES ? "pending" : "skipped" };
  return pages;
}

/** One page: rendered at 300 dpi, then read by tesseract, which also turns sideways or upside-down scans (--psm 1). */
async function readPage(file: string, n: number): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-"));
  try {
    const img = path.join(dir, "p");
    await exec("pdftoppm", ["-png", "-r", "300", "-f", String(n), "-l", String(n), "-singlefile", file, img], { timeout: 60_000 });
    const { stdout } = await exec("tesseract", [`${img}.png`, "-", "--psm", "1", "-l", "eng"], { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    return stdout.replace(/\r/g, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Writes one page's OCR result, unless the document went to the Trash or was deleted meanwhile. */
function savePage(id: number, n: number, text: string) {
  const d = get<{ pages: string }>("SELECT pages FROM documents WHERE id = ? AND deleted_at IS NULL", id);
  if (!d) return;
  const pages = J(d.pages, []) as Page[];
  const p = pages.find((x) => x.n === n);
  if (!p || p.meta?.ocr !== "pending") return;
  p.text = text;
  p.meta = { ...p.meta, ocr: text ? "done" : "none" };
  run("UPDATE documents SET pages = ? WHERE id = ?", JSON.stringify(pages), id);
}

const PENDING = `kind = 'pdf' AND deleted_at IS NULL AND pages LIKE '%"ocr":"pending"%'`;
let running = false;
/** Starts the background reader if there is work and it is not already running. */
export function startOcr() {
  if (running || !ocrAvailable()) return;
  running = true;
  loop().catch((e) => console.error("OCR stopped:", e?.message || e)).finally(() => { running = false; });
}

async function loop() {
  for (;;) {
    const d = get<{ id: number; case_id: number; file_path: string; pages: string }>(`SELECT id, case_id, file_path, pages FROM documents WHERE ${PENDING} ORDER BY id LIMIT 1`);
    if (!d) return;
    const todo = (J(d.pages, []) as Page[]).filter((p) => p.meta?.ocr === "pending").map((p) => p.n);
    const file = d.file_path ? await localPath(d.file_path).catch(() => null) : null;
    let read = 0;
    for (const n of todo) {
      let text = "";
      if (file) {
        try { text = await readPage(file, n); } catch (e: any) { console.error(`OCR failed on page ${n} of document ${d.id}:`, e?.code || e?.message); }
      }
      savePage(d.id, n, text);
      if (text) read++;
    }
    audit(d.case_id, null, "document.ocr", { document: d.id, pages: todo.length, read });
  }
}

/** At start: PDFs imported before OCR existed get their empty pages queued once, then the reader starts. */
export function resumeOcr() {
  if (!ocrAvailable()) return;
  const docs = all<{ id: number; pages: string }>("SELECT id, pages FROM documents WHERE kind = 'pdf' AND deleted_at IS NULL");
  for (const d of docs) {
    const pages = J(d.pages, []) as Page[];
    if (!pages.some((p) => !p.text.trim() && !p.meta?.ocr)) continue;
    let n = pages.filter((p) => p.meta?.ocr === "pending").length;
    for (const p of pages) if (!p.text.trim() && !p.meta?.ocr) p.meta = { ...p.meta, ocr: n++ < OCR_MAX_PAGES ? "pending" : "skipped" };
    run("UPDATE documents SET pages = ? WHERE id = ?", JSON.stringify(pages), d.id);
  }
  startOcr();
}
