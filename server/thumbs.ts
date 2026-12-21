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
import { cropPng, decodePng, encodePng, type Region } from "./png.ts";
import { ocrAvailable, readImage } from "./ocr.ts";

const exec = promisify(execFile);
const DIR = path.join(DATA_DIR, "cache", "thumbs");
// 24 dpi: an A4 page is about 200 px wide, sharp at the panel's 96 px on a high-density screen.
const DPI = "24";

// Several thumbnails are asked for at once while scrolling: render two at a time so the server stays responsive.
let active = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 2) await new Promise<void>((r) => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; waiting.shift()?.(); }
}

/** The PNG file of page n of a stored PDF, rendered once. Null when the stored file is missing. */
export async function thumbFile(docId: number, key: string, n: number): Promise<string | null> {
  const out = path.join(DIR, String(docId), `${n}.png`);
  if (fs.existsSync(out)) return out;
  const file = await localPath(key);
  if (!file) return null;
  return slot(async () => {
    if (fs.existsSync(out)) return out;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const prefix = `${out}.${process.pid}.tmp`;
    await exec("pdftoppm", ["-png", "-r", DPI, "-f", String(n), "-l", String(n), "-singlefile", file, prefix], { timeout: 30_000 });
    fs.renameSync(`${prefix}.png`, out);
    return out;
  });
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

/**
 * The PNG file of an area of page n (a JPG or PNG has one page), cut from the stored file. `r` is in fractions of
 * the page's width and height. Null when the stored file is missing.
 */
export async function areaFile(docId: number, key: string, kind: string, n: number, r: Region): Promise<string | null> {
  const dir = path.join(DIR, String(docId)), id = [r.x, r.y, r.w, r.h].map((v) => Math.round(v * 10000)).join("-");
  const out = path.join(dir, `area-${n}-${id}.png`);
  if (fs.existsSync(out)) return out;
  const file = await localPath(key);
  if (!file) return null;
  return slot(async () => {
    if (fs.existsSync(out)) return out;
    fs.mkdirSync(dir, { recursive: true });
    const page = path.join(dir, `${n}@${AREA_DPI}.png`);
    if (!fs.existsSync(page)) {
      // An image is drawn at its own pixels (72 dpi on a page of its size in points); a PDF page at AREA_DPI.
      const src = kind === "image" ? await imageAsPdf(file, path.join(dir, "image.pdf")) : file, dpi = kind === "image" ? "72" : String(AREA_DPI);
      const prefix = `${page}.${process.pid}.tmp`;
      await exec("pdftoppm", ["-png", "-r", dpi, "-f", String(n), "-l", String(n), "-singlefile", src, prefix], { timeout: 60_000 });
      fs.renameSync(`${prefix}.png`, page);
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
