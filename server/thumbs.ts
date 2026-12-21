// Small page images for the page panel of a PDF. Made on first request with pdftoppm and kept in a disposable
// cache under DATA_DIR (removed when the document is deleted forever); the stored PDF itself is never changed.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import "./pdftools.ts";
import { DATA_DIR } from "./db.ts";
import { localPath } from "./storage.ts";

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

/** Removes a document's cached page images (when the document is deleted forever). */
export function dropThumbs(docId: number) {
  fs.rmSync(path.join(DIR, String(docId)), { recursive: true, force: true });
}
