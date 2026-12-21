// Page images: small ones for the page panel of a PDF, and the cut-out areas that evidence and important marks
// point to. Made on first request with pdftoppm and kept in a disposable cache under DATA_DIR (removed when the
// document is deleted forever); the stored file itself is never changed.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import "./pdftools.ts";
import { DATA_DIR } from "./db.ts";
import { localPath } from "./storage.ts";
import PDFDocument from "pdfkit";
import { cropPng, decodePng, encodePng, rotatePng, type Region } from "./png.ts";
import { ocrAvailable, orientation, readImage } from "./ocr.ts";

const exec = promisify(execFile);
const DIR = path.join(DATA_DIR, "cache", "thumbs");
// 24 dpi: an A4 page is about 200 px wide, sharp at the panel's 96 px on a high-density screen.
const DPI = "24";

// Several thumbnails are asked for at once while scrolling: render two at a time so the server stays responsive.
let active = 0;
const waiting: (() => void)[] = [];
// A page being looked at (urgent) goes ahead of the thumbnails waiting in the page panel.
async function slot<T>(fn: () => Promise<T>, urgent = false): Promise<T> {
  if (active >= 2) await new Promise<void>((r) => (urgent ? waiting.unshift(r) : waiting.push(r)));
  active++;
  try { return await fn(); } finally { active--; waiting.shift()?.(); }
}

// Areas are cut from a page drawn at 200 dpi: sharp in the pack and readable for OCR.
const AREA_DPI = 200;

/** A one-page PDF holding a JPG or PNG at its own size, so pdftoppm draws images and PDF pages the same way. */
async function imageAsPdf(file: string, out: string) {
  if (fs.existsSync(out)) return out;
  const doc = new PDFDocument({ autoFirstPage: false });
  const img = (doc as any).openImage(file);
  doc.addPage({ size: [img.width, img.height], margin: 0 });
  doc.image(img, 0, 0, { width: img.width, height: img.height });
  const tmp = `${out}.${process.pid}.tmp`;
  await new Promise<void>((ok, bad) => { const s = fs.createWriteStream(tmp); s.on("finish", ok); s.on("error", bad); doc.pipe(s); doc.end(); });
  fs.renameSync(tmp, out);
  return out;
}

/** Page n drawn at AREA_DPI as stored (not turned), cached. Call inside a slot. */
async function rawPage(dir: string, file: string, kind: string, n: number) {
  const page = path.join(dir, `${n}@${AREA_DPI}.png`);
  if (fs.existsSync(page)) return page;
  fs.mkdirSync(dir, { recursive: true });
  // An image is drawn at its own pixels (72 dpi on a page of its size in points); a PDF page at AREA_DPI.
  const src = kind === "image" ? await imageAsPdf(file, path.join(dir, "image.pdf")) : file, dpi = kind === "image" ? "72" : String(AREA_DPI);
  const prefix = `${page}.${process.pid}.tmp`;
  await exec("pdftoppm", ["-png", "-r", dpi, "-f", String(n), "-l", String(n), "-singlefile", src, prefix], { timeout: 60_000 });
  fs.renameSync(`${prefix}.png`, page);
  return page;
}

/**
 * How far page n of a PDF must be turned (degrees clockwise) to stand upright, from the OCR orientation check
 * (--psm 0) on the page image; 0 for images, when OCR is not installed, or when the check is unsure. Cached.
 */
export async function pageTurn(docId: number, key: string, kind: string, n: number, urgent = false): Promise<number> {
  if (kind !== "pdf" || !ocrAvailable()) return 0;
  const dir = path.join(DIR, String(docId)), out = path.join(dir, `${n}.turn`);
  if (fs.existsSync(out)) return Number(fs.readFileSync(out, "utf8")) || 0;
  const file = await localPath(key);
  if (!file) return 0;
  return slot(async () => {
    if (fs.existsSync(out)) return Number(fs.readFileSync(out, "utf8")) || 0;
    const turn = await orientation(await rawPage(dir, file, kind, n));
    fs.writeFileSync(out, String(turn));
    return turn;
  }, urgent);
}

/** The small PNG of page n of a stored PDF, turned upright, rendered once. Null when the stored file is missing. */
export async function thumbFile(docId: number, key: string, n: number): Promise<string | null> {
  const turn = await pageTurn(docId, key, "pdf", n);
  const out = path.join(DIR, String(docId), turn ? `${n}-t${turn}.png` : `${n}.png`);
  if (fs.existsSync(out)) return out;
  const file = await localPath(key);
  if (!file) return null;
  return slot(async () => {
    if (fs.existsSync(out)) return out;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const prefix = `${out}.${process.pid}.tmp`;
    await exec("pdftoppm", ["-png", "-r", DPI, "-f", String(n), "-l", String(n), "-singlefile", file, prefix], { timeout: 30_000 });
    if (turn) { fs.writeFileSync(`${prefix}.png`, encodePng(rotatePng(decodePng(fs.readFileSync(`${prefix}.png`)), turn))); }
    fs.renameSync(`${prefix}.png`, out);
    return out;
  });
}

/**
 * The PNG file of an area of page n (a JPG or PNG has one page), cut from the stored file. `r` is in fractions of
 * the page image turned by `r.turn` (the upright page the user drew on; none for areas drawn before pages were
 * turned). Null when the stored file is missing.
 */
export async function areaFile(docId: number, key: string, kind: string, n: number, r: Region): Promise<string | null> {
  const turn = r.turn || 0;
  const dir = path.join(DIR, String(docId)), id = [r.x, r.y, r.w, r.h].map((v) => Math.round(v * 10000)).join("-");
  const out = path.join(dir, `area-${n}-${id}${turn ? `-t${turn}` : ""}.png`);
  if (fs.existsSync(out)) return out;
  const file = await localPath(key);
  if (!file) return null;
  return slot(async () => {
    if (fs.existsSync(out)) return out;
    let page = await rawPage(dir, file, kind, n);
    if (turn) {
      const upright = path.join(dir, `${n}@${AREA_DPI}-t${turn}.png`);
      if (!fs.existsSync(upright)) { fs.writeFileSync(`${upright}.tmp`, encodePng(rotatePng(decodePng(fs.readFileSync(page)), turn))); fs.renameSync(`${upright}.tmp`, upright); }
      page = upright;
    }
    fs.writeFileSync(`${out}.tmp`, encodePng(cropPng(decodePng(fs.readFileSync(page)), r)));
    fs.renameSync(`${out}.tmp`, out);
    return out;
  });
}

/** Text read (OCR) from an area: only a caption for the user to check, never the evidence itself. "" when none. */
export async function areaText(file: string): Promise<string> {
  if (!ocrAvailable()) return "";
  try { return (await readImage(file)).trim().slice(0, 4000); } catch { return ""; }
}

/** Removes a document's cached page images (when the document is deleted forever). */
export function dropThumbs(docId: number) {
  fs.rmSync(path.join(DIR, String(docId)), { recursive: true, force: true });
}
