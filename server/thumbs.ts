// Page images: small ones for the page panel of a PDF, and the cut-out areas that evidence and important marks
// point to. Made on first request with pdftoppm and kept in a disposable cache under DATA_DIR (removed when the
// document is deleted forever); the stored file itself is never changed.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import "./pdftools.ts";
import { DATA_DIR, get, J } from "./db.ts";
import { localPath } from "./storage.ts";
import PDFDocument from "pdfkit";
import { cropPng, decodePng, encodePng, rotatePng, type Region } from "./png.ts";
import { ocrAvailable, orientation, readImage } from "./ocr.ts";

const exec = promisify(execFile);
const DIR = path.join(DATA_DIR, "cache", "thumbs");
// 24 dpi: an A4 page is about 200 px wide, sharp at the panel's 96 px on a high-density screen.
const DPI = "24";

// Several pages are asked for at once while scrolling: two jobs at a time, so the server stays responsive.
// Work for pages being looked at goes first, each kind in the order it was asked for: thumbnails (a tenth of a
// second each, so a page shows its blurred preview at once), then page images, then the turn checks of the pages
// around them. Background work (text-layer words, checks ahead of time) never takes more than one of the two.
type Kind = "thumb" | "image" | true | false;
let active = 0, background = 0, lastUrgent = 0;
const queues = { thumb: [] as (() => void)[], image: [] as (() => void)[], urgent: [] as (() => void)[], background: [] as (() => void)[] };
const queueOf = (k: Kind) => (k === "thumb" ? queues.thumb : k === "image" ? queues.image : k ? queues.urgent : queues.background);
function next() {
  const go = queues.thumb.shift() ?? queues.image.shift() ?? queues.urgent.shift() ?? (background < 1 ? queues.background.shift() : undefined);
  go?.();
}
async function slot<T>(fn: () => Promise<T>, kind: Kind = false, onWait?: (hurry: () => void) => void): Promise<T> {
  if (kind) lastUrgent = Date.now();
  let bg = !kind;
  if (active >= 2 || (bg && background >= 1)) await new Promise<void>((resolve) => {
    const entry = () => resolve();
    queueOf(kind).push(entry);
    // Moves this job from the background queue to the end of the urgent one (someone opened the page).
    onWait?.(() => {
      const i = queues.background.indexOf(entry);
      if (i < 0) return;
      queues.background.splice(i, 1); bg = false; queues.urgent.push(entry);
      if (active < 2) next();
    });
  });
  active++; if (bg) background++;
  try { return await fn(); } finally { active--; if (bg) background--; next(); }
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
 * How far page n of a PDF must be turned (degrees clockwise) to stand upright. A page with a good text layer reads
 * it from the direction its text runs (pdftotext, a few milliseconds); a scanned page, or one whose text layer does
 * not fit it, from the OCR orientation check (tesseract --psm 0) on the page image. 0 for images, and when neither
 * can tell. Cached.
 */
export async function pageTurn(docId: number, key: string, kind: string, n: number, urgent = false): Promise<number> {
  if (kind !== "pdf") return 0;
  const dir = path.join(DIR, String(docId)), out = path.join(dir, `${n}.turn`);
  if (fs.existsSync(out)) return Number(fs.readFileSync(out, "utf8")) || 0;
  // One check per page at a time: the viewer, the thumbnail and the background check share it. A request for the
  // page on screen moves a check still waiting for a slot to the front.
  const k = `${docId}:${n}`, busy = checking.get(k);
  if (busy) { if (urgent) busy.hurry(); return busy.done; }
  let hurry = () => {};
  const done = (async () => {
    const file = await localPath(key);
    if (!file) return 0;
    const fromText = await textTurn(docId, file, n);
    if (fromText !== null || !ocrAvailable()) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(out, String(fromText ?? 0));
      return fromText ?? 0;
    }
    return slot(async () => {
      if (fs.existsSync(out)) return Number(fs.readFileSync(out, "utf8")) || 0;
      const turn = await orientation(await rawPage(dir, file, kind, n));
      fs.writeFileSync(out, String(turn));
      return turn;
    }, urgent, (h) => (hurry = h));
  })().finally(() => checking.delete(k));
  checking.set(k, { done, hurry: () => hurry() });
  return done;
}
const checking = new Map<string, { done: Promise<number>; hurry: () => void }>();

/** Each page's size in points as drawn (pdfinfo: size, turned by the page's rotation), cached per document. */
async function pageSizes(docId: number, file: string): Promise<Record<number, [number, number]>> {
  const dir = path.join(DIR, String(docId)), cache = path.join(dir, "sizes2.json");
  if (fs.existsSync(cache)) return JSON.parse(fs.readFileSync(cache, "utf8"));
  const sizes: Record<number, [number, number]> = {};
  try {
    const { stdout } = await exec("pdfinfo", ["-f", "1", "-l", "100000", file], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
    const rot: Record<number, number> = {};
    for (const m of stdout.matchAll(/^Page\s+(\d+)\s+rot:\s+(\d+)/gm)) rot[Number(m[1])] = Number(m[2]);
    for (const m of stdout.matchAll(/^Page\s+(\d+)\s+size:\s+([\d.]+) x ([\d.]+)/gm)) {
      const n = Number(m[1]), w = Number(m[2]), h = Number(m[3]);
      if (w > 0 && h > 0) sizes[n] = (rot[n] ?? 0) % 180 ? [h, w] : [w, h];
    }
  } catch { return {}; }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(cache, JSON.stringify(sizes));
  return sizes;
}

/**
 * Every page of a PDF as it will be drawn: its shape (width / height) and its upright turn where that is already
 * known. Lets the viewer give each page its final size, and skip asking for the turn, before the image arrives.
 */
export async function pageShapes(docId: number, key: string, pages: number): Promise<{ shapes: Record<number, number>; turns: Record<number, number> }> {
  const dir = path.join(DIR, String(docId));
  const turns: Record<number, number> = {};
  for (let n = 1; n <= pages; n++) {
    const t = path.join(dir, `${n}.turn`);
    if (fs.existsSync(t)) turns[n] = Number(fs.readFileSync(t, "utf8")) || 0;
  }
  const file = await localPath(key);
  const shapes: Record<number, number> = {};
  if (file) for (const [n, [w, h]] of Object.entries(await pageSizes(docId, file))) shapes[Number(n)] = w / h;
  return { shapes, turns };
}

// The stored pages of the documents being checked, so a background check of every page reads them once.
const pagesOf = new Map<number, { at: number; pages: any[] }>();
function storedPage(docId: number, n: number) {
  let hit = pagesOf.get(docId);
  if (!hit || Date.now() - hit.at > 60_000) {
    const row = get("SELECT pages FROM documents WHERE id=?", docId);
    hit = { at: Date.now(), pages: row ? J(row.pages, []) : [] };
    pagesOf.set(docId, hit);
  }
  return hit.pages.find((p: any) => p.n === n);
}

/**
 * The turn that makes page n upright, read from the direction its text layer runs: consecutive words side by side
 * read left to right (0) or right to left (180); words one under the other read downwards (the page lies on its
 * side: 270) or upwards (90). Null for a scanned page, or when the text layer is thin, does not fit the page or the
 * stored text, or its words do not agree on one direction: the OCR check decides then.
 */
export async function textTurn(docId: number, file: string, n: number): Promise<number | null> {
  const page = storedPage(docId, n);
  if (!page || page.meta?.ocr || !String(page.text || "").trim()) return null;
  const size = (await pageSizes(docId, file))[n];
  if (!size) return null;
  const [W, H] = size;
  let stdout = "";
  try { ({ stdout } = await exec("pdftotext", ["-bbox-layout", "-f", String(n), "-l", String(n), file, "-"], { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 })); }
  catch { return null; }
  const boxes: WordBox[] = [];
  let off = 0;
  for (const m of stdout.matchAll(/<word xMin="([-\d.e]+)" yMin="([-\d.e]+)" xMax="([-\d.e]+)" yMax="([-\d.e]+)">([^<]*)<\/word>/g)) {
    const [x0, y0, x1, y1] = m.slice(1, 5).map(Number);
    if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) { off++; continue; }
    boxes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, t: m[5] });
  }
  if (boxes.length < 5 || off > boxes.length / 5) return null;
  const tied = alignWords(boxes, String(page.text)).filter((w) => w.s >= 0).length;
  if (tied < boxes.length * 0.6) return null;
  const votes: Record<number, number> = { 0: 0, 90: 0, 180: 0, 270: 0 };
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > 0.5 * Math.min(a1 - a0, b1 - b0);
  for (let i = 1; i < boxes.length; i++) {
    const a = boxes[i - 1], b = boxes[i];
    const sameRow = overlap(a.y, a.y + a.h, b.y, b.y + b.h), sameColumn = overlap(a.x, a.x + a.w, b.x, b.x + b.w);
    if (sameRow && !sameColumn) votes[b.x > a.x ? 0 : 180]++;
    else if (sameColumn && !sameRow) votes[b.y > a.y ? 270 : 90]++;
  }
  const total = Object.values(votes).reduce((x, y) => x + y, 0);
  const [best, count] = Object.entries(votes).sort((x, y) => y[1] - x[1])[0];
  return total >= 4 && count >= total * 0.75 ? Number(best) : null;
}

const warming = new Set<number>();
/**
 * Works out which way up every page of a PDF stands, in the background and one page at a time, when it is imported:
 * when the document is first opened, every page already has its upright size and turn.
 */
export function warmTurns(docId: number, key: string, pages: number) {
  if (warming.has(docId)) return;
  warming.add(docId);
  (async () => {
    for (let n = 1; n <= pages; n++) {
      // Steps aside while someone is looking at pages, so their pages get both slots.
      while (Date.now() - lastUrgent < 2000) await new Promise((r) => setTimeout(r, 500));
      await pageTurn(docId, key, "pdf", n);
    }
  })().catch((e) => console.error("page check failed", docId, e?.message)).finally(() => warming.delete(docId));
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
  }, "thumb"); // small and quick, and only asked for when in view
}

/**
 * The PNG file of an area of page n (a JPG or PNG has one page), cut from the stored file. `r` is in fractions of
 * the page image turned by `r.turn` (the upright page the user drew on; none for areas drawn before pages were
 * turned). Null when the stored file is missing.
 */
export async function areaFile(docId: number, key: string, kind: string, n: number, r: Region): Promise<string | null> {
  const turn = r.turn || 0;
  const dir = path.join(DIR, String(docId)), id = [r.x, r.y, r.w, r.h].map((v) => Math.round(v * 10000)).join("-");
  // The whole page is the page image someone is looking at: served as drawn, ahead of thumbnails.
  if (r.x === 0 && r.y === 0 && r.w === 1 && r.h === 1) {
    const file = await localPath(key);
    return file ? slot(() => uprightPage(dir, file, kind, n, turn), "image") : null;
  }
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
export type PlacedWord = WordBox & { s: number; e: number };

/**
 * The words of page n of a PDF with their boxes, in fractions of the upright page image, each tied to the page's
 * stored text. They come from the PDF's own text layer (pdftotext -bbox-layout, turned with the page) when it is
 * good, and from OCR (tesseract) of the upright image for scanned pages or a broken text layer. Cached per page.
 */
export async function pageWords(docId: number, key: string, n: number, text: string, scanned: boolean): Promise<{ turn: number; words: PlacedWord[] }> {
  const turn = await pageTurn(docId, key, "pdf", n, true);
  const dir = path.join(DIR, String(docId)), out = path.join(dir, `${n}-t${turn}.words3.json`);
  const cached = () => (fs.existsSync(out) ? { turn, words: JSON.parse(fs.readFileSync(out, "utf8")) as PlacedWord[] } : null);
  const hit = cached();
  if (hit) return hit;
  const file = await localPath(key);
  if (!file) return { turn, words: [] };
  return slot(async () => {
    const again = cached();
    if (again) return again;
    let words = scanned ? null : await layerWords(dir, file, n, turn, text);
    if (!words && ocrAvailable()) words = alignWords(await ocrWords(dir, file, n, turn), text);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${out}.tmp`, JSON.stringify(words ?? []));
    fs.renameSync(`${out}.tmp`, out);
    return { turn, words: words ?? [] };
  }); // background: the text layer follows the image
}

/** One quarter turn clockwise of a box given in fractions of the page, `turn` degrees in all. */
function turnBox(b: WordBox, turn: number): WordBox {
  let r = b;
  for (let q = 0; q < turn / 90; q++) r = { ...r, x: 1 - (r.y + r.h), y: r.x, w: r.h, h: r.w };
  return r;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/**
 * Words from the PDF's text layer, or null when that layer is missing or does not match the page as shown (too
 * few words, boxes off the page, or words that are not in the stored text): OCR is used then.
 */
async function layerWords(dir: string, file: string, n: number, turn: number, text: string): Promise<PlacedWord[] | null> {
  // The frame of pdftotext's boxes is the page as pdftoppm draws it, so the raw image gives its size in points.
  const raw = pngSize(fs.readFileSync(await rawPage(dir, file, "pdf", n)));
  const W = (raw.w * 72) / AREA_DPI, H = (raw.h * 72) / AREA_DPI;
  let stdout = "";
  try { ({ stdout } = await exec("pdftotext", ["-bbox-layout", "-f", String(n), "-l", String(n), file, "-"], { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 })); }
  catch { return null; }
  const boxes: WordBox[] = [];
  let off = 0;
  for (const m of stdout.matchAll(/<word xMin="([-\d.e]+)" yMin="([-\d.e]+)" xMax="([-\d.e]+)" yMax="([-\d.e]+)">([^<]*)<\/word>/g)) {
    const [x0, y0, x1, y1] = m.slice(1, 5).map(Number), t = m[5].replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ENT[e]).trim();
    if (!t) continue;
    if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) { off++; continue; }
    boxes.push(turnBox({ x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H, t }, turn));
  }
  if (boxes.length < 3 || off > boxes.length / 5) return null;
  const words = alignWords(boxes, text);
  return words.filter((w) => w.s >= 0).length >= words.length * 0.6 ? words : null;
}

/** Words read by OCR (tesseract, TSV) from the upright page image, thresholded as in ocr.ts so shaded tables are read too. Call inside a slot. */
async function ocrWords(dir: string, file: string, n: number, turn: number): Promise<WordBox[]> {
  const img = await uprightPage(dir, file, "pdf", n, turn);
  const { w: W, h: H } = pngSize(fs.readFileSync(img));
  const { stdout } = await exec("tesseract", [img, "-", "--psm", "4", "-l", "eng", "-c", "thresholding_method=2", "tsv"], { timeout: 180_000, maxBuffer: 32 * 1024 * 1024 });
  const words: WordBox[] = [];
  for (const line of stdout.split("\n").slice(1)) {
    const c = line.split("\t");
    // level 5 is a word: left, top, width, height, confidence, text
    if (c[0] !== "5" || !c[11]?.trim()) continue;
    const [l, t, w, h] = c.slice(6, 10).map(Number);
    words.push({ x: l / W, y: t / H, w: w / W, h: h / H, t: c[11].trim() });
  }
  return words;
}

/** Width and height of a PNG, from its header. */
function pngSize(buf: Buffer) { return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; }

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
/**
 * Ties each OCR word to the same word in the page's stored text (start and end offsets), in reading order, so a
 * search hit, a quote or a selection on the image maps to the text the evidence is saved from. A word that is not
 * found close ahead is tied by its place when as many words as stored ones stand between two tied words (an "I" read
 * as "|", a dash); otherwise it stays untied (s = -1).
 */
export function alignWords(words: WordBox[], text: string): PlacedWord[] {
  const tokens = [...text.matchAll(/\S+/g)].map((m) => ({ s: m.index!, e: m.index! + m[0].length, k: norm(m[0]) }));
  let j = 0;
  const at = words.map((w) => {
    const k = norm(w.t);
    if (!k) return -1;
    for (let i = j; i < Math.min(tokens.length, j + 40); i++) {
      const t = tokens[i];
      if (t.k && (t.k === k || (k.length >= 4 && t.k.length >= 4 && (t.k.startsWith(k) || k.startsWith(t.k))))) { j = i + 1; return i; }
    }
    return -1;
  });
  for (let i = 0; i < at.length; i++) {
    if (at[i] >= 0) continue;
    let end = i;
    while (end < at.length && at[end] < 0) end++;
    const from = i ? at[i - 1] + 1 : 0, to = end < at.length ? at[end] : tokens.length;
    if (to - from === end - i) for (let k = i; k < end; k++) at[k] = from + k - i;
    i = end;
  }
  return words.map((w, i) => (at[i] < 0 ? { ...w, s: -1, e: -1 } : { ...w, s: tokens[at[i]].s, e: tokens[at[i]].e }));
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
