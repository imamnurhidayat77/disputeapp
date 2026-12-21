// Turns a page image upright for OCR without an image library: reads the PNG that pdftoppm writes
// (8-bit, not interlaced), converts it to grey, rotates it by 90, 180 or 270 degrees clockwise and writes a
// PGM, which tesseract reads directly.
import fs from "node:fs";
import zlib from "node:zlib";

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** Grey pixels of an 8-bit PNG (grey, grey+alpha, RGB or RGBA). Throws on anything else. */
function readPng(buf: Buffer) {
  let pos = 8, w = 0, h = 0, type = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), kind = buf.toString("ascii", pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === "IHDR") {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9];
      if (data[8] !== 8 || data[12] !== 0 || !CHANNELS[type]) throw new Error("unsupported PNG");
    } else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    pos += 12 + len;
  }
  const ch = CHANNELS[type], stride = w * ch, raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(stride * h), grey = Buffer.alloc(w * h);
  // PNG filters: each row says how it was predicted from the row above and the pixel to its left.
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride, up = row - stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? px[row + i - ch] : 0, b = y ? px[up + i] : 0, c = y && i >= ch ? px[up + i - ch] : 0;
      let v = raw[src + i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[row + i] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = row + x * ch;
      grey[y * w + x] = ch >= 3 ? (px[o] * 299 + px[o + 1] * 587 + px[o + 2] * 114) / 1000 : px[o];
    }
  }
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
