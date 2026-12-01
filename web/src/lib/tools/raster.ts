// Pictures for the free tools: loading files, scaling without blur, and finding the pixel grid in art that was
// upscaled or made by an image generator. All in the browser; nothing is uploaded.

/** The largest picture the tools read, so a huge photo can't freeze the tab. Bigger ones are scaled down first. */
export const MAX_INPUT = 4096;

export function canvasOf(img: ImageData): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  c.getContext("2d")!.putImageData(img, 0, 0);
  return c;
}

/** Decodes an image file (PNG, JPEG, WebP, a GIF's first frame...) to pixels, at most MAX_INPUT on a side. */
export async function decodeImage(blob: Blob): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob);
  const k = Math.min(1, MAX_INPUT / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * k));
  const h = Math.max(1, Math.round(bitmap.height * k));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = k < 1;
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return ctx.getImageData(0, 0, w, h);
}

export function pngBlob(img: ImageData, scale = 1): Promise<Blob> {
  const src = canvasOf(img);
  const c = document.createElement("canvas");
  c.width = img.width * scale;
  c.height = img.height * scale;
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG failed"))), "image/png"));
}

export async function blobBytes(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}

/** The output size for a target width, keeping the picture's shape (at least 1 pixel each way). */
export function fitSize(w: number, h: number, width: number): [number, number] {
  return [Math.max(1, Math.round(width)), Math.max(1, Math.round((h * width) / w))];
}

/**
 * Scales a picture down by averaging every source pixel each output pixel covers (an area average), weighting
 * colours by their opacity so transparent edges don't turn dark. Smoother and steadier than the browser's resize.
 */
export function downscale(img: ImageData, w: number, h: number): ImageData {
  const out = new ImageData(w, h);
  const { width: sw, height: sh, data } = img;
  const fx = sw / w, fy = sh / h;
  for (let y = 0; y < h; y++) {
    const y0 = y * fy, y1 = (y + 1) * fy;
    for (let x = 0; x < w; x++) {
      const x0 = x * fx, x1 = (x + 1) * fx;
      let r = 0, g = 0, b = 0, a = 0, area = 0;
      for (let sy = Math.floor(y0); sy < Math.min(sh, Math.ceil(y1)); sy++) {
        const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
        for (let sx = Math.floor(x0); sx < Math.min(sw, Math.ceil(x1)); sx++) {
          const wgt = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx));
          const i = (sy * sw + sx) * 4;
          const al = data[i + 3] * wgt;
          r += data[i] * al;
          g += data[i + 1] * al;
          b += data[i + 2] * al;
          a += al;
          area += wgt;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out.data[o] = r / a;
        out.data[o + 1] = g / a;
        out.data[o + 2] = b / a;
      }
      out.data[o + 3] = area ? a / area : 0;
    }
  }
  return out;
}

// ---------- the pixel grid of upscaled or generated pixel art

export type Grid = { size: number; ox: number; oy: number; cols: number; rows: number };

/** How much each column (or row) differs from the one before it: high where a pixel boundary runs. */
function profile(img: ImageData, vertical: boolean): Float32Array {
  const { width: w, height: h, data } = img;
  const n = vertical ? h : w;
  const other = vertical ? w : h;
  const out = new Float32Array(n);
  const lum = (i: number) => data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11 + data[i + 3] * 0.5;
  // Every pixel along the line would be slow on big pictures; 256 samples are plenty.
  const step = Math.max(1, Math.floor(other / 256));
  for (let a = 1; a < n; a++) {
    let s = 0;
    for (let b = 0; b < other; b += step) {
      const i = vertical ? (a * w + b) * 4 : (b * w + a) * 4;
      const j = vertical ? ((a - 1) * w + b) * 4 : (b * w + a - 1) * 4;
      s += Math.abs(lum(i) - lum(j));
    }
    out[a] = s;
  }
  return out;
}

/** The best offset for one pixel size, and how strongly the boundaries line up with it (above 1 is better than chance). */
function fit(p: Float32Array, size: number): { score: number; offset: number } {
  let mean = 0;
  for (let i = 1; i < p.length; i++) mean += p[i];
  mean /= Math.max(1, p.length - 1);
  if (mean === 0) return { score: 0, offset: 0 };
  let best = { score: 0, offset: 0 };
  const steps = Math.max(1, Math.round(size * 2));
  for (let s = 0; s < steps; s++) {
    const offset = (s / steps) * size;
    let sum = 0, n = 0;
    for (let t = offset; t < p.length; t += size) {
      const i = Math.round(t);
      if (i <= 0 || i >= p.length) continue;
      // Generated art drifts by a pixel here and there: take the strongest of the three nearest lines.
      sum += Math.max(p[i], p[i - 1] ?? 0, p[i + 1] ?? 0);
      n++;
    }
    if (n < 3) continue;
    const score = sum / n / mean;
    if (score > best.score) best = { score, offset };
  }
  return best;
}

/**
 * Finds the size of the art's pixels in an upscaled or generated picture, from 2 to 64 screen pixels, fractions
 * allowed (generators often draw at sizes like 21.3). Prefers the smallest size that explains the boundaries
 * nearly as well as the best one, so it doesn't pick a multiple of the real size. Null when there is no clear grid.
 */
export function detectGrid(img: ImageData): Grid | null {
  const px = profile(img, false), py = profile(img, true);
  const max = Math.min(64, Math.floor(Math.min(img.width, img.height) / 4));
  const scored: { size: number; score: number; ox: number; oy: number }[] = [];
  for (let size = 2; size <= max; size += size < 8 ? 0.05 : 0.1) {
    const a = fit(px, size), b = fit(py, size);
    scored.push({ size, score: (a.score + b.score) / 2, ox: a.offset, oy: b.offset });
  }
  if (!scored.length) return null;
  const top = scored.reduce((m, s) => (s.score > m.score ? s : m));
  if (top.score < 1.6) return null;
  // Art with big flat areas has few edges on most grid lines, so a multiple of the real size (whose lines happen
  // to land on the strong edges) can score best. Take the smallest size the best one is a whole multiple of,
  // as long as it still clearly explains the edges.
  const local = (size: number) =>
    scored.filter((s) => Math.abs(s.size - size) <= Math.max(0.15, size * 0.01)).reduce<(typeof scored)[number] | null>((m, s) => (!m || s.score > m.score ? s : m), null);
  let pick = top;
  for (let n = Math.floor(top.size / 2); n >= 2; n--) {
    const cand = local(top.size / n);
    if (cand && cand.score >= Math.max(1.6, top.score * 0.6)) {
      pick = cand;
      break;
    }
  }
  return gridFor(img, pick.size, pick.ox, pick.oy);
}

export function gridFor(img: ImageData, size: number, ox: number, oy: number): Grid {
  ox = ((ox % size) + size) % size;
  oy = ((oy % size) + size) % size;
  return {
    size,
    ox,
    oy,
    cols: Math.max(1, Math.round((img.width - ox) / size)),
    rows: Math.max(1, Math.round((img.height - oy) / size)),
  };
}

/**
 * One output pixel per grid cell: the most common colour in the middle of the cell (its edges are where the
 * blur and stray pixels are), so every art pixel comes out as one clean colour.
 */
export function sampleGrid(img: ImageData, g: Grid): ImageData {
  const out = new ImageData(g.cols, g.rows);
  const { width: w, height: h, data } = img;
  for (let r = 0; r < g.rows; r++)
    for (let c = 0; c < g.cols; c++) {
      const x0 = g.ox + c * g.size, y0 = g.oy + r * g.size;
      const inset = g.size * 0.25;
      const xa = Math.max(0, Math.floor(x0 + inset)), xb = Math.min(w, Math.max(xa + 1, Math.ceil(x0 + g.size - inset)));
      const ya = Math.max(0, Math.floor(y0 + inset)), yb = Math.min(h, Math.max(ya + 1, Math.ceil(y0 + g.size - inset)));
      const votes = new Map<number, number>();
      let rs = 0, gs = 0, bs = 0, as = 0, n = 0;
      for (let y = ya; y < yb; y++)
        for (let x = xa; x < xb; x++) {
          const i = (y * w + x) * 4;
          // Colours rounded to 5 bits each, so tiny noise doesn't split the vote.
          const k = ((data[i] >> 3) << 15) | ((data[i + 1] >> 3) << 10) | ((data[i + 2] >> 3) << 5) | (data[i + 3] >> 7);
          votes.set(k, (votes.get(k) ?? 0) + 1);
          rs += data[i];
          gs += data[i + 1];
          bs += data[i + 2];
          as += data[i + 3];
          n++;
        }
      const o = (r * g.cols + c) * 4;
      if (!n) continue;
      const [key] = [...votes].reduce((m, v) => (v[1] > m[1] ? v : m));
      // Average the actual pixels that voted for the winner, for the exact colour.
      let rr = 0, gg = 0, bb = 0, aa = 0, m = 0;
      for (let y = ya; y < yb; y++)
        for (let x = xa; x < xb; x++) {
          const i = (y * w + x) * 4;
          const k = ((data[i] >> 3) << 15) | ((data[i + 1] >> 3) << 10) | ((data[i + 2] >> 3) << 5) | (data[i + 3] >> 7);
          if (k !== key) continue;
          rr += data[i];
          gg += data[i + 1];
          bb += data[i + 2];
          aa += data[i + 3];
          m++;
        }
      out.data[o] = m ? rr / m : rs / n;
      out.data[o + 1] = m ? gg / m : gs / n;
      out.data[o + 2] = m ? bb / m : bs / n;
      out.data[o + 3] = (m ? aa / m : as / n) >= 128 ? 255 : 0;
    }
  return out;
}

// ---------- scaling up without blur

export function nearest(img: ImageData, k: number): ImageData {
  const { width: w, height: h, data } = img;
  const out = new ImageData(w * k, h * k);
  const o32 = new Uint32Array(out.data.buffer);
  const s32 = new Uint32Array(data.buffer, data.byteOffset, w * h);
  for (let y = 0; y < h * k; y++) {
    const row = ((y / k) | 0) * w;
    for (let x = 0; x < w * k; x++) o32[y * w * k + x] = s32[row + ((x / k) | 0)];
  }
  return out;
}

/** Scale2x (AdvMAME2x / EPX): doubles a picture and rounds its diagonal steps, with no new colours. */
export function scale2x(img: ImageData): ImageData {
  const { width: w, height: h } = img;
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, w * h);
  const out = new ImageData(w * 2, h * 2);
  const o = new Uint32Array(out.data.buffer);
  const at = (x: number, y: number) => s[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  const W = w * 2;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const E = at(x, y), B = at(x, y - 1), D = at(x - 1, y), F = at(x + 1, y), H = at(x, y + 1);
      let e0 = E, e1 = E, e2 = E, e3 = E;
      if (B !== H && D !== F) {
        e0 = D === B ? D : E;
        e1 = B === F ? F : E;
        e2 = D === H ? D : E;
        e3 = H === F ? F : E;
      }
      const i = y * 2 * W + x * 2;
      o[i] = e0;
      o[i + 1] = e1;
      o[i + W] = e2;
      o[i + W + 1] = e3;
    }
  return out;
}

/** Scale3x (AdvMAME3x): the same idea at three times the size. */
export function scale3x(img: ImageData): ImageData {
  const { width: w, height: h } = img;
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, w * h);
  const out = new ImageData(w * 3, h * 3);
  const o = new Uint32Array(out.data.buffer);
  const at = (x: number, y: number) => s[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  const W = w * 3;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const A = at(x - 1, y - 1), B = at(x, y - 1), C = at(x + 1, y - 1);
      const D = at(x - 1, y), E = at(x, y), F = at(x + 1, y);
      const G = at(x - 1, y + 1), H = at(x, y + 1), I = at(x + 1, y + 1);
      let e = [E, E, E, E, E, E, E, E, E];
      if (B !== H && D !== F) {
        e = [
          D === B ? D : E,
          (D === B && E !== C) || (B === F && E !== A) ? B : E,
          B === F ? F : E,
          (D === B && E !== G) || (D === H && E !== A) ? D : E,
          E,
          (B === F && E !== I) || (H === F && E !== C) ? F : E,
          D === H ? D : E,
          (D === H && E !== I) || (H === F && E !== G) ? H : E,
          H === F ? F : E,
        ];
      }
      const i = y * 3 * W + x * 3;
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[i + r * W + c] = e[r * 3 + c];
    }
  return out;
}

export type Upscaler = "nearest" | "scale2x" | "scale3x";

/** Scales by a whole number: Scale2x/3x for the factors they cover (applied repeatedly), nearest for the rest. */
export function upscale(img: ImageData, k: number, how: Upscaler): ImageData {
  if (k <= 1) return img;
  if (how === "scale2x" && (k & (k - 1)) === 0) {
    let out = img;
    for (let f = k; f > 1; f /= 2) out = scale2x(out);
    return out;
  }
  if (how === "scale3x" && (k === 3 || k === 9)) return k === 3 ? scale3x(img) : scale3x(scale3x(img));
  if (how !== "nearest") {
    // Smooth as far as the factor allows, then whole-number nearest for the rest (e.g. 6× = Scale3x then 2×).
    const step = how === "scale2x" ? 2 : 3;
    if (k % step === 0) return nearest(how === "scale2x" ? scale2x(img) : scale3x(img), k / step);
  }
  return nearest(img, k);
}

/** Places a picture in the middle of a bigger canvas (transparent, or filled with a colour). */
export function pad(img: ImageData, w: number, h: number, fill: [number, number, number] | null): ImageData {
  const out = new ImageData(w, h);
  const o = new Uint32Array(out.data.buffer);
  if (fill) {
    const v = new Uint32Array(new Uint8ClampedArray([fill[0], fill[1], fill[2], 255]).buffer)[0];
    o.fill(v);
  }
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  const x0 = Math.floor((w - img.width) / 2), y0 = Math.floor((h - img.height) / 2);
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const v = s[y * img.width + x];
      const a = v >>> 24;
      if (a === 0) continue;
      o[(y + y0) * w + x + x0] = v;
    }
  return out;
}

/** Copies a rectangle out of a picture (parts outside it are transparent). */
export function crop(img: ImageData, x: number, y: number, w: number, h: number): ImageData {
  const out = new ImageData(w, h);
  const o = new Uint32Array(out.data.buffer);
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  for (let r = 0; r < h; r++) {
    const sy = y + r;
    if (sy < 0 || sy >= img.height) continue;
    for (let c = 0; c < w; c++) {
      const sx = x + c;
      if (sx < 0 || sx >= img.width) continue;
      o[r * w + c] = s[sy * img.width + sx];
    }
  }
  return out;
}

/** Draws a picture into another at (x, y). */
export function blit(dst: ImageData, src: ImageData, x: number, y: number) {
  const d = new Uint32Array(dst.data.buffer);
  const s = new Uint32Array(src.data.buffer, src.data.byteOffset, src.width * src.height);
  for (let r = 0; r < src.height; r++) {
    const dy = y + r;
    if (dy < 0 || dy >= dst.height) continue;
    for (let c = 0; c < src.width; c++) {
      const dx = x + c;
      if (dx < 0 || dx >= dst.width) continue;
      d[dy * dst.width + dx] = s[r * src.width + c];
    }
  }
}

/** True when a picture already looks like pixel art at 1× (few colours), so tools can skip resampling. */
export function countColors(img: ImageData, stopAt = 4096): number {
  const seen = new Set<number>();
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  for (let i = 0; i < s.length && seen.size < stopAt; i++) if (s[i] >>> 24 >= 128) seen.add(s[i] | 0xff000000);
  return seen.size;
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/**
 * How many times pixel art was enlarged with hard edges: the largest k where the picture is made of k×k blocks of
 * one colour (1 when it isn't). Several pictures (animation frames) are checked together.
 */
export function blockScale(images: ImageData[]): number {
  let k = 0;
  for (const img of images) {
    const { width: w, height: h } = img;
    const s = new Uint32Array(img.data.buffer, img.data.byteOffset, w * h);
    k = gcd(gcd(k, w), h);
    for (let y = 0; y < h && k !== 1; y++) {
      let run = 1;
      for (let x = 1; x < w; x++) {
        if (s[y * w + x] === s[y * w + x - 1]) run++;
        else {
          k = gcd(k, run);
          run = 1;
          if (k === 1) break;
        }
      }
    }
    for (let x = 0; x < w && k !== 1; x++) {
      let run = 1;
      for (let y = 1; y < h; y++) {
        if (s[y * w + x] === s[(y - 1) * w + x]) run++;
        else {
          k = gcd(k, run);
          run = 1;
          if (k === 1) break;
        }
      }
    }
    if (k === 1) return 1;
  }
  return Math.max(1, k);
}

/** Undoes a hard-edged k× enlargement: one pixel from each k×k block. */
export function shrink(img: ImageData, k: number): ImageData {
  if (k <= 1) return img;
  const w = Math.floor(img.width / k), h = Math.floor(img.height / k);
  const out = new ImageData(w, h);
  const o = new Uint32Array(out.data.buffer);
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o[y * w + x] = s[y * k * img.width + x * k];
  return out;
}
