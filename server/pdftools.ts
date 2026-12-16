// Puts tools/bin (PDFKit stand-ins built by `npm run setup:pdf` on macOS) on PATH,
// after any real poppler install, so pdftotext/pdftoppm resolve either way.
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../tools/bin");
if (fs.existsSync(bin) && !(process.env.PATH || "").split(path.delimiter).includes(bin)) {
  process.env.PATH = [process.env.PATH, bin].filter(Boolean).join(path.delimiter);
}
