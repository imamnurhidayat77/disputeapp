// Turns a page image upright for OCR without an image library: reads the PNG that pdftoppm writes
// (8-bit, not interlaced), converts it to grey, rotates it by 90, 180 or 270 degrees clockwise and writes a
// PGM, which tesseract reads directly.
import fs from "node:fs";
import { decodePng } from "./png.ts";

/** Grey pixels of an 8-bit PNG. */
function readPng(buf: Buffer) {
  const { w, h, ch, px } = decodePng(buf), grey = Buffer.alloc(w * h);
  for (let i = 0; i < w * h; i++) { const o = i * ch; grey[i] = ch >= 3 ? (px[o] * 299 + px[o + 1] * 587 + px[o + 2] * 114) / 1000 : px[o]; }
  return { w, h, grey };
}

/** Writes `png` rotated clockwise by `deg` (0, 90, 180 or 270) as a PGM file at `out`. */
export function uprightPgm(png: string, deg: number, out: string) {
  const { w, h, grey } = readPng(fs.readFileSync(png));
  const turn = ((deg % 360) + 360) % 360, side = turn === 90 || turn === 270;
  const W = side ? h : w, H = side ? w : h, o = Buffer.alloc(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [X, Y] = turn === 90 ? [h - 1 - y, x] : turn === 180 ? [w - 1 - x, h - 1 - y] : turn === 270 ? [y, w - 1 - x] : [x, y];
    o[Y * W + X] = grey[y * w + x];
  }
  fs.writeFileSync(out, Buffer.concat([Buffer.from(`P5\n${W} ${H}\n255\n`), o]));
}
