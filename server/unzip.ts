// Opens a .zip for import: from a library drop, or a zip attached to an email ("Unpack zip").
// Everything stays in memory; a password is used for this one read and never stored, logged or audited.
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter, configure, ERR_INVALID_PASSWORD, ERR_ENCRYPTED } from "@zip.js/zip.js";
import { HttpError } from "./errors.ts";

configure({ useWebWorkers: false });

const MB = 1024 * 1024;
/** Zip bomb limits: a zip over any of them is refused as a whole (imports are all or nothing). */
export const ZIP_LIMITS = { files: 200, total: 300 * MB, file: 50 * MB };

export type ZipFile = { name: string; buf: Buffer };
export type ZipResult = { files: ZipFile[]; skipped: { name: string; reason: string }[] };

/** Starts like a zip (local file header "PK\3\4"); an empty zip has only the end record "PK\5\6". */
export const looksLikeZip = (buf: Buffer) => buf.length >= 4 && (buf.readUInt32LE(0) === 0x04034b50 || buf.readUInt32LE(0) === 0x06054b50);

class Overflow extends Error {}
/** Collects one file, and stops the moment it passes `room` bytes, whatever the zip's header claimed. */
class CappedWriter extends Uint8ArrayWriter {
  constructor(private room: number) { super(); }
  writeUint8Array(array: Uint8Array) {
    this.room -= array.length;
    if (this.room < 0) throw new Overflow();
    return (Uint8ArrayWriter.prototype as any).writeUint8Array.call(this, array);
  }
}

const tooBig = (zip: string) => new HttpError(400, `${zip} unpacks to more than the limits allow (200 files, 50 MB per file, 300 MB in all). Nothing was imported.`);

/**
 * The files in a zip, each with its own name only (folders are flattened). Folders, __MACOSX and
 * dotfiles are left out without a word. `reject` gives the reason a file is skipped, or null to keep it.
 * Throws HttpError 422 with code zip_password / zip_password_wrong so the client can ask for the password.
 */
export async function unzip(zip: string, data: Buffer, opts: { password?: string; reject: (name: string) => string | null }): Promise<ZipResult> {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
  const out: ZipResult = { files: [], skipped: [] };
  try {
    let entries;
    try { entries = await reader.getEntries(); } catch { throw new HttpError(400, `${zip} is not a zip file that can be opened.`); }
    // First the listing only: refuse a zip over the limits before unpacking a single byte of it.
    const keep: { e: (typeof entries)[number]; name: string }[] = [];
    let count = 0, declared = 0;
    for (const e of entries) {
      if (e.directory) continue;
      const parts = e.filename.split(/[\\/]+/).filter(Boolean);
      const name = parts.at(-1) ?? "";
      if (!name || parts.some((p) => p === "__MACOSX" || p.startsWith("."))) continue;
      if (++count > ZIP_LIMITS.files) throw tooBig(zip);
      const reason = opts.reject(name);
      if (reason) { out.skipped.push({ name, reason }); continue; }
      if (e.uncompressedSize > ZIP_LIMITS.file) { out.skipped.push({ name, reason: "larger than 50 MB" }); continue; }
      declared += e.uncompressedSize;
      if (declared > ZIP_LIMITS.total) throw tooBig(zip);
      keep.push({ e, name });
    }
    // Then unpack, counting real bytes: a header can lie, so the writer stops at the limit too.
    let total = 0;
    for (const { e, name } of keep) {
      if (e.encrypted && !opts.password) throw new HttpError(422, `${zip} is protected by a password.`, "zip_password");
      let bytes: Uint8Array;
      try {
        bytes = await e.getData!(new CappedWriter(Math.min(ZIP_LIMITS.file, ZIP_LIMITS.total - total)), { password: opts.password, checkSignature: true });
      } catch (err: any) {
        if (err instanceof Overflow) throw tooBig(zip);
        const msg = String(err?.message);
        if (msg === ERR_ENCRYPTED) throw new HttpError(422, `${zip} is protected by a password.`, "zip_password");
        // A wrong ZipCrypto password passes its one-byte check about once in 256 tries, then fails the checksum.
        if (msg === ERR_INVALID_PASSWORD || (e.encrypted && /signature/i.test(msg))) throw new HttpError(422, `The password is not right for ${zip}. Check it and try again.`, "zip_password_wrong");
        // A file larger than its header says is how a zip bomb hides: refuse the whole zip.
        if (/uncompressed size/i.test(msg)) throw new HttpError(400, `${zip} is damaged or gives wrong file sizes, so it was not opened. Nothing was imported.`);
        out.skipped.push({ name, reason: /compression/i.test(msg) ? "packed in a way that cannot be opened" : "damaged, so it could not be unpacked" });
        continue;
      }
      total += bytes.length;
      out.files.push({ name, buf: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
    }
    return out;
  } finally {
    await reader.close().catch(() => {});
  }
}

/** The parts of an Office file (itself a zip) whose path matches, as text. Same limits as a zip, so a small file cannot unpack to gigabytes. */
export async function zipParts(data: Buffer, want: RegExp): Promise<Map<string, string>> {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
  try {
    const out = new Map<string, string>();
    let room = ZIP_LIMITS.file;
    for (const e of await reader.getEntries()) {
      if (e.directory || !want.test(e.filename)) continue;
      const bytes = await e.getData!(new CappedWriter(room), { checkSignature: true });
      room -= bytes.length;
      out.set(e.filename, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"));
    }
    return out;
  } finally {
    await reader.close().catch(() => {});
  }
}
