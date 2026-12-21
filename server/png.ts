// A small PNG reader and writer, so page images can be cut without an image library. Reads 8-bit,
// non-interlaced PNGs (grey, grey+alpha, RGB, RGBA), which is what pdftoppm writes.
import zlib from "node:zlib";

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
const TYPE: Record<number, number> = { 1: 0, 2: 4, 3: 2, 4: 6 };
export type Png = { w: number; h: number; ch: number; px: Buffer };

/** The pixels of an 8-bit PNG. Throws on anything else. */
export function decodePng(buf: Buffer): Png {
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
  const ch = CHANNELS[type], stride = w * ch, raw = zlib.inflateSync(Buffer.concat(idat)), px = Buffer.alloc(stride * h);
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
  }
  return { w, h, ch, px };
}

function chunk(kind: string, data: Buffer) {
  const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(kind, "ascii"), data]);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** An 8-bit PNG of the given pixels (no filtering: the images are small). */
export function encodePng({ w, h, ch, px }: Png): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = TYPE[ch];
  const stride = w * ch, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) px.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** The image turned clockwise by `deg` (0, 90, 180 or 270). */
export function rotatePng(img: Png, deg: number): Png {
  const turn = ((deg % 360) + 360) % 360;
  if (!turn) return img;
  const { w, h, ch, px } = img, side = turn === 90 || turn === 270, W = side ? h : w, H = side ? w : h, o = Buffer.alloc(W * H * ch);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = turn === 90 ? h - 1 - y : turn === 180 ? w - 1 - x : y, Y = turn === 90 ? x : turn === 180 ? h - 1 - y : w - 1 - x;
    px.copy(o, (Y * W + X) * ch, (y * w + x) * ch, (y * w + x + 1) * ch);
  }
  return { w: W, h: H, ch, px: o };
}

/** An area in fractions of the page image; `turn` is how far that image was turned upright (degrees clockwise). */
export type Region = { x: number; y: number; w: number; h: number; turn?: number };

/** The part of an image inside `r`, whose values are fractions of the image's width and height. */
export function cropPng(img: Png, r: Region): Png {
  const x0 = Math.max(0, Math.floor(r.x * img.w)), y0 = Math.max(0, Math.floor(r.y * img.h));
  const w = Math.max(1, Math.min(img.w - x0, Math.round(r.w * img.w))), h = Math.max(1, Math.min(img.h - y0, Math.round(r.h * img.h)));
  const px = Buffer.alloc(w * h * img.ch);
  for (let y = 0; y < h; y++) img.px.copy(px, y * w * img.ch, ((y0 + y) * img.w + x0) * img.ch, ((y0 + y) * img.w + x0 + w) * img.ch);
  return { w, h, ch: img.ch, px };
}
