// Stored files (uploads and issued packs), addressed by a relative key such as "files/12/<name>".
// Local disk under DATA_DIR by default. With STORAGE_URL set (the Cloudflare deploy), files live in R2
// behind the Worker's gateway and DATA_DIR only keeps a disposable cache for the PDF tools.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type express from "express";
import { DATA_DIR } from "./db.ts";

const REMOTE = (process.env.STORAGE_URL || "").replace(/\/+$/, "");
const CACHE_DIR = path.join(DATA_DIR, "cache");
// Keys are built by the server, never taken from a request; this still refuses anything that could leave the store.
const KEY = /^(files|packs)\/\d+\/[\w.\-]+$/;

function checkKey(key: string) {
  if (!KEY.test(key)) throw new Error(`invalid storage key: ${key}`);
}

/** Rows written before keys existed hold an absolute path on local disk; they keep working there. */
const isLegacyPath = (key: string) => !REMOTE && path.isAbsolute(key);

const remoteUrl = (key: string) => `${REMOTE}/${key}`;

/** Where the file lives (local store) or is cached (remote store) on this machine. */
function diskPath(key: string) {
  if (isLegacyPath(key)) return key;
  checkKey(key);
  return path.join(REMOTE ? CACHE_DIR : DATA_DIR, key);
}

export async function saveBlob(key: string, data: Buffer) {
  checkKey(key);
  const file = diskPath(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  if (!REMOTE) return;
  const res = await fetch(remoteUrl(key), { method: "PUT", body: new Uint8Array(data) });
  if (!res.ok) throw new Error(`storage upload failed (${res.status})`);
}

/** Removes a stored file for good (Delete forever in the Trash). A file that is already gone is not an error. */
export async function deleteBlob(key: string) {
  const file = diskPath(key);
  fs.rmSync(file, { force: true });
  if (!REMOTE) return;
  const res = await fetch(remoteUrl(key), { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`storage delete failed (${res.status})`);
}

/** A path on this machine for tools that need a real file (pdftotext, pdftoppm). Null when the file is missing. */
/** The size of a stored file when it is on this machine (always for the local store), else null. */
export function sizeOnDisk(key: string): number | null {
  try { return fs.statSync(diskPath(key)).size; } catch { return null; }
}

export async function localPath(key: string): Promise<string | null> {
  const file = diskPath(key);
  if (fs.existsSync(file)) return file;
  if (!REMOTE) return null;
  const res = await fetch(remoteUrl(key));
  if (res.status === 404) return null;
  if (!res.ok || !res.body) throw new Error(`storage download failed (${res.status})`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(tmp));
  fs.renameSync(tmp, file);
  return file;
}

/** Streams a stored file to the response, or answers 404 when it is missing. Headers are set by the caller. */
export async function sendBlob(res: express.Response, key: string) {
  const file = await localPath(key).catch((e) => { console.error("file fetch failed", e.message); return null; });
  if (!file) {
    res.removeHeader("Content-Disposition");
    return void res.status(404).json({ error: "The stored file is missing." });
  }
  fs.createReadStream(file)
    .on("error", (e) => { console.error("file read failed", e.message); if (!res.headersSent) res.status(404).json({ error: "The stored file is missing." }); else res.destroy(); })
    .pipe(res);
}

/** The file name shown to the user: the stored name without its unique prefix. */
export const displayName = (key: string) => path.basename(key).replace(/^\d+_[0-9a-f]+_/, "").replace(/[^\w.\- ]/g, "_");
