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

/** One page: rendered at 300 dpi, then read by tesseract, which also turns sideways or upside-down scans. */
async function readPage(file: string, n: number): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-"));
  try {
    const img = path.join(dir, "p");
    await exec("pdftoppm", ["-png", "-r", "300", "-f", String(n), "-l", String(n), "-singlefile", file, img], { timeout: 60_000 });
    // --psm 12 (sparse text, with orientation): unlike --psm 1 it keeps small margin numbers such as (b) and (c).
    // Sauvola thresholding reads text on highlighter and grey shading, which the default loses (amounts included).
    const { stdout } = await exec("tesseract", [`${img}.png`, "-", "--psm", "12", "-l", "eng", "-c", "thresholding_method=2", "tsv"], { timeout: 180_000, maxBuffer: 32 * 1024 * 1024 });
    return layoutText(stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

type Line = { x: number; y: number; w: number; h: number; text: string };
// A clause number in the margin: 13.3, 4., (a), (iii), iv), 2.1.4
const LABEL = /^(?:\(?[a-z]{1,4}\)|\(?[0-9]{1,3}\)|[0-9]{1,3}(?:\.[0-9]{1,3}){0,3}\.?|[ivxlt]{1,5}[.)])$/i;

/**
 * Text in reading order from tesseract's TSV (one row per word, with its line and box).
 * Tesseract reads the margin with clause numbers (13.3, (a), (iii)) as a column of its own and writes it before
 * the paragraphs, so a number lands far from its clause. Here every line is placed by its position on the
 * upright page, and a number in the margin joins the line beside it.
 */
export function layoutText(tsv: string): string {
  const lines = new Map<string, Line & { words: { x: number; y: number; t: string }[] }>();
  for (const row of tsv.split("\n").slice(1)) {
    const c = row.split("\t");
    if (c[0] !== "5" || !c[11]?.trim()) continue;
    const key = c.slice(1, 5).join(".");
    const [x, y, w, h] = c.slice(6, 10).map(Number);
    const l = lines.get(key) ?? { x, y, w, h, text: "", words: [] };
    if (!lines.has(key)) lines.set(key, l);
    l.words.push({ x, y, t: c[11].trim() });
    const r = Math.max(l.x + l.w, x + w), b = Math.max(l.y + l.h, y + h);
    l.x = Math.min(l.x, x); l.y = Math.min(l.y, y); l.w = r - l.x; l.h = b - l.y;
  }
  if (!lines.size) return "";
  const all = [...lines.values()];
  // Which way the text runs, from the order of the words in each line: across, down (page turned 90°), up, or backwards.
  let right = 0, down = 0, up = 0, left = 0;
  for (const l of all) for (let i = 1; i < l.words.length; i++) {
    const dx = l.words[i].x - l.words[i - 1].x, dy = l.words[i].y - l.words[i - 1].y;
    if (Math.abs(dx) >= Math.abs(dy)) dx > 0 ? right++ : left++; else dy > 0 ? down++ : up++;
  }
  const W = Math.max(...all.map((l) => l.x + l.w)), H = Math.max(...all.map((l) => l.y + l.h));
  const turn = Math.max(right, down, up, left);
  const upright = all.map((l): Line => {
    const text = l.words.map((w) => w.t).join(" ");
    if (turn === down && down > right) return { x: l.y, y: W - (l.x + l.w), w: l.h, h: l.w, text };
    if (turn === up && up > right) return { x: H - (l.y + l.h), y: l.x, w: l.h, h: l.w, text };
    if (turn === left && left > right) return { x: W - (l.x + l.w), y: H - (l.y + l.h), w: l.w, h: l.h, text };
    return { x: l.x, y: l.y, w: l.w, h: l.h, text };
  }).sort((a, b) => a.y - b.y || a.x - b.x);
  // Rows: a margin number joins the line it sits beside, and pieces of one line split by tesseract join again
  // (they overlap by half a line or more; pieces must be close, so two columns of text stay apart).
  const rows: Line[] = [];
  for (const l of upright) {
    const near = rows.find((r) => {
      const overlap = Math.min(r.y + r.h, l.y + l.h) - Math.max(r.y, l.y);
      if (overlap < Math.min(r.h, l.h) / 2) return false;
      const [a, b] = r.x < l.x ? [r, l] : [l, r];
      const gap = b.x - (a.x + a.w);
      return gap > 0 && (LABEL.test(a.text) || gap < 3 * Math.min(a.h, b.h));
    });
    if (!near) { rows.push({ ...l }); continue; }
    const [a, b] = near.x < l.x ? [near, l] : [l, near];
    Object.assign(near, { text: `${fixLabel(a.text)} ${b.text}`, x: a.x, y: Math.min(a.y, b.y), w: b.x + b.w - a.x, h: Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y) });
  }
  rows.sort((a, b) => a.y - b.y || a.x - b.x);
  const lineH = rows.map((r) => r.h).sort((a, b) => a - b)[Math.floor(rows.length / 2)] || 1;
  let out = "";
  rows.forEach((r, i) => {
    if (i) out += r.y - (rows[i - 1].y + rows[i - 1].h) > lineH * 0.8 ? "\n\n" : "\n";
    out += LABEL.test(r.text) ? fixLabel(r.text) : r.text;
  });
  return out.trim();
}

// Small roman numerals in brackets are often misread: (iti) -> (iii), (it) -> (ii), (1v) -> (iv). Single letters stay: (l) is a list letter.
function fixLabel(s: string) {
  return s.replace(/^\(([ivxlt1|]{2,5})\)$/i, (_, r: string) => `(${r.replace(/[lt1|]/gi, "i")})`);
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
