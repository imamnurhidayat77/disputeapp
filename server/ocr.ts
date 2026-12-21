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
import { uprightPgm } from "./rotate.ts";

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

/** The turn (degrees clockwise) that makes a page upright, from tesseract's orientation check (--psm 0); 0 if unsure. */
async function orientation(img: string): Promise<number> {
  try {
    const { stdout } = await exec("tesseract", [img, "-", "--psm", "0"], { timeout: 60_000 });
    const turn = Number(/Rotate:\s*(\d+)/.exec(stdout)?.[1] ?? 0), conf = Number(/Orientation confidence:\s*([\d.]+)/.exec(stdout)?.[1] ?? 0);
    // A page with very few letters gives a guess with low confidence: better left as it is than turned wrongly.
    return conf >= 1.5 && [90, 180, 270].includes(turn) ? turn : 0;
  } catch {
    return 0; // "Too few characters": a blank or nearly blank page
  }
}

/**
 * One page: rendered at 300 dpi, its orientation found (--psm 0) and the image turned upright, then read as one
 * column of lines (--psm 4) with the spaces between words kept, so a clause number (13.3, (a), (iii)) stays on
 * the line of its clause. Sauvola thresholding also reads text on highlighter or grey shading.
 */
async function readPage(file: string, n: number): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-"));
  try {
    const img = path.join(dir, "p");
    await exec("pdftoppm", ["-png", "-r", "300", "-f", String(n), "-l", String(n), "-singlefile", file, img], { timeout: 60_000 });
    let input = `${img}.png`;
    const turn = await orientation(input);
    if (turn) { uprightPgm(input, turn, `${img}.pgm`); input = `${img}.pgm`; }
    const { stdout } = await exec("tesseract", [input, "-", "--psm", "4", "-l", "eng", "-c", "preserve_interword_spaces=1", "-c", "thresholding_method=2"], { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    return tidyOcr(stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Trailing spaces and extra blank lines go; a very long gap (a page number far to the right) shrinks to 8 spaces; misread roman numerals at the start of a line are fixed. */
export function tidyOcr(s: string) {
  return s.replace(/\r/g, "").replace(/[ \t]+$/gm, "").replace(/ {9,}/g, " ".repeat(8)).replace(/\n{3,}/g, "\n\n")
    // (iti) -> (iii), (it) -> (ii), (1v) -> (iv); a single letter stays, since (l) is a list letter.
    .replace(/^(\s*)\(([ivxlt1|]{2,5})\)(?= )/gim, (_, sp: string, r: string) => `${sp}(${r.replace(/[lt1|]/gi, "i")})`)
    .trim();
}

/** Writes one page's OCR result, unless the document went to the Trash or was deleted meanwhile. */
function savePage(id: number, n: number, text: string) {
  const d = get<{ pages: string }>("SELECT pages FROM documents WHERE id = ? AND deleted_at IS NULL", id);
  if (!d) return;
  const pages = J(d.pages, []) as Page[];
  const p = pages.find((x) => x.n === n);
  if (!p || p.meta?.ocr !== "pending") return;
  // A page read again keeps its earlier text when the new reading finds nothing (or fails).
  if (text) p.text = text;
  p.meta = { ...p.meta, ocr: p.text ? "done" : "none" };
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

/**
 * Read again: the OCR pages of a document go back in the queue, except pages that carry evidence or important
 * passages (their offsets point into the current text, and an approved claim or a pack may rely on them).
 * Evidence in the Trash counts too, so restoring it later still lands on the right words.
 */
export function queueReadAgain(docId: number): { queued: number; kept: number } {
  const d = get<{ pages: string }>("SELECT pages FROM documents WHERE id = ?", docId)!;
  const pages = J(d.pages, []) as Page[];
  const used = new Set<number>([
    ...all<{ location: string }>("SELECT location FROM evidence WHERE document_id = ?", docId).map((e) => Number(J(e.location, {}).page)),
    ...all<{ page: number }>("SELECT page FROM highlights WHERE document_id = ?", docId).map((h) => h.page),
  ]);
  let queued = 0, kept = 0;
  for (const p of pages) {
    if (p.meta?.ocr !== "done" && p.meta?.ocr !== "none") continue;
    if (used.has(p.n)) { kept++; continue; }
    p.meta = { ...p.meta, ocr: "pending" };
    queued++;
  }
  if (queued) run("UPDATE documents SET pages = ? WHERE id = ?", JSON.stringify(pages), docId);
  return { queued, kept };
}
