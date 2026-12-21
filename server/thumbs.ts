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

/** Page n at AREA_DPI turned clockwise by `turn`, cached. Call inside a slot. */
async function uprightPage(dir: string, file: string, kind: string, n: number, turn: number) {
  const page = await rawPage(dir, file, kind, n);
  if (!turn) return page;
  const upright = path.join(dir, `${n}@${AREA_DPI}-t${turn}.png`);
  if (!fs.existsSync(upright)) { fs.writeFileSync(`${upright}.tmp`, encodePng(rotatePng(decodePng(fs.readFileSync(page)), turn))); fs.renameSync(`${upright}.tmp`, upright); }
  return upright;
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
    const page = await uprightPage(dir, file, kind, n, turn);
    fs.writeFileSync(`${out}.tmp`, encodePng(cropPng(decodePng(fs.readFileSync(page)), r)));
    fs.renameSync(`${out}.tmp`, out);
    return out;
  });
}

export type WordBox = { x: number; y: number; w: number; h: number; t: string };

/**
 * The words of page n of a PDF with their boxes, in fractions of the upright page image, read by OCR (tesseract,
 * TSV output) from that image: the same pixels the user sees, whatever the PDF's own text layer or rotation.
 * Cached per page. Empty when OCR is not installed or the stored file is missing.
 */
export async function pageWords(docId: number, key: string, n: number): Promise<{ turn: number; words: WordBox[] }> {
  const turn = await pageTurn(docId, key, "pdf", n, true);
  if (!ocrAvailable()) return { turn, words: [] };
  const dir = path.join(DIR, String(docId)), out = path.join(dir, `${n}-t${turn}.words.json`);
  if (fs.existsSync(out)) return { turn, words: JSON.parse(fs.readFileSync(out, "utf8")) };
  const file = await localPath(key);
  if (!file) return { turn, words: [] };
  return slot(async () => {
    if (fs.existsSync(out)) return { turn, words: JSON.parse(fs.readFileSync(out, "utf8")) };
    const img = await uprightPage(dir, file, "pdf", n, turn);
    const { w: W, h: H } = pngSize(fs.readFileSync(img));
    const { stdout } = await exec("tesseract", [img, "-", "--psm", "4", "-l", "eng", "tsv"], { timeout: 180_000, maxBuffer: 32 * 1024 * 1024 });
    const words: WordBox[] = [];
    for (const line of stdout.split("\n").slice(1)) {
      const c = line.split("\t");
      // level 5 is a word: left, top, width, height, confidence, text
      if (c[0] !== "5" || !c[11]?.trim()) continue;
      const [l, t, w, h] = c.slice(6, 10).map(Number);
      words.push({ x: l / W, y: t / H, w: w / W, h: h / H, t: c[11].trim() });
    }
    fs.writeFileSync(`${out}.tmp`, JSON.stringify(words));
    fs.renameSync(`${out}.tmp`, out);
    return { turn, words };
  }, true);
}

/** Width and height of a PNG, from its header. */
function pngSize(buf: Buffer) { return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; }

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
/**
 * Ties each OCR word to the same word in the page's stored text (start and end offsets), in reading order, so a
 * search hit, a quote or a selection on the image maps to the text the evidence is saved from. A word that is not
 * found close ahead (misread, or not in the text) stays untied (s = -1).
 */
export function alignWords(words: WordBox[], text: string) {
  const tokens = [...text.matchAll(/\S+/g)].map((m) => ({ s: m.index!, e: m.index! + m[0].length, k: norm(m[0]) }));
  let j = 0;
  return words.map((w) => {
    const k = norm(w.t);
    if (!k) return { ...w, s: -1, e: -1 };
    for (let i = j; i < Math.min(tokens.length, j + 40); i++) {
      const t = tokens[i];
      if (t.k && (t.k === k || (k.length >= 4 && t.k.length >= 4 && (t.k.startsWith(k) || k.startsWith(t.k))))) { j = i + 1; return { ...w, s: t.s, e: t.e }; }
    }
    return { ...w, s: -1, e: -1 };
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
