// Colour work for the free tools: palettes, colour reduction and dithering. Everything runs in the visitor's
// browser on plain arrays; colours are compared in OKLab, where equal distances look about equally different.

export type Rgb = [r: number, g: number, b: number];

/** Palettes the tools offer by name. The same values as the app's built-in palettes where they overlap. */
export const PRESET_PALETTES: { id: string; name: string; colors: string }[] = [
  { id: "pico8", name: "PICO-8 (16)", colors: "000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa" },
  { id: "gameboy", name: "Game Boy (4)", colors: "0f380f 306230 8bac0f 9bbc0f" },
  { id: "db16", name: "DawnBringer 16", colors: "140c1c 442434 30346d 4e4a4e 854c30 346524 d04648 757161 597dce d27d2c 8595a1 6daa2c d2aa99 6dc2ca dad45e deeed6" },
  { id: "db32", name: "DawnBringer 32", colors: "000000 222034 45283c 663931 8f563b df7126 d9a066 eec39a fbf236 99e550 6abe30 37946e 4b692f 524b24 323c39 3f3f74 306082 5b6ee1 639bff 5fcde4 cbdbfc ffffff 9badb7 847e87 696a6a 595652 76428a ac3232 d95763 d77bba 8f974a 8a6f30" },
  { id: "edg32", name: "Endesga 32", colors: "be4a2f d87644 ead4aa e4a672 b86f50 743f39 3f2832 9e2835 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e 124e89 0095e9 2ce8f5 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 ff0044 181425 68386c b55088 f6757a e8b796 c28569" },
  { id: "grayscale", name: "Grayscale (16)", colors: "000000 111111 222222 333333 444444 555555 666666 777777 888888 999999 aaaaaa bbbbbb cccccc dddddd eeeeee ffffff" },
  { id: "1bit", name: "1-bit (black and white)", colors: "000000 ffffff" },
];

export function hexToRgb(hex: string): Rgb | null {
  const h = hex.trim().replace(/^#|^0x/i, "");
  if (/^[0-9a-f]{3}$/i.test(h)) return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16)) as Rgb;
  if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
  return null;
}

export const rgbToHex = ([r, g, b]: Rgb) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

export function presetColors(id: string): Rgb[] {
  const p = PRESET_PALETTES.find((x) => x.id === id);
  return p ? parsePaletteText(p.colors) : [];
}

/**
 * Colours from palette text: hex lists (Lospec's .hex, one per line or separated by spaces and commas), GIMP .gpl
 * and JASC .pal files. Up to 255 colours, duplicates dropped.
 */
export function parsePaletteText(text: string): Rgb[] {
  const out: Rgb[] = [];
  const seen = new Set<string>();
  const add = (c: Rgb | null) => {
    if (!c || out.length >= 255) return;
    const k = c.join(",");
    if (!seen.has(k)) {
      seen.add(k);
      out.push(c);
    }
  };
  const lines = text.split(/\r?\n/);
  if (/^GIMP Palette/.test(lines[0] ?? "")) {
    for (const line of lines.slice(1)) {
      const m = line.match(/^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/);
      if (m) add([+m[1], +m[2], +m[3]].map((v) => Math.min(255, v)) as Rgb);
    }
    return out;
  }
  if (/^JASC-PAL/.test(lines[0] ?? "")) {
    for (const line of lines.slice(3)) {
      const m = line.match(/^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\s*$/);
      if (m) add([+m[1], +m[2], +m[3]].map((v) => Math.min(255, v)) as Rgb);
    }
    return out;
  }
  for (const token of text.match(/#?(?:0x)?[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) ?? []) add(hexToRgb(token));
  return out;
}

/** The distinct opaque colours of a picture (alpha ≥ 128), for using a palette image (a row of swatches). */
export function colorsOfImage(img: ImageData, max = 255): Rgb[] {
  const seen = new Set<number>();
  const out: Rgb[] = [];
  const d = img.data;
  for (let i = 0; i < d.length && out.length < max; i += 4) {
    if (d[i + 3] < 128) continue;
    const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    if (!seen.has(k)) {
      seen.add(k);
      out.push([d[i], d[i + 1], d[i + 2]]);
    }
  }
  return out;
}

// ---------- OKLab

const lin = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const LIN = Float32Array.from({ length: 256 }, (_, i) => lin(i));

export function oklab(r: number, g: number, b: number): [number, number, number] {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Finds the nearest palette colour to an RGB colour, with a cache: pictures repeat colours a lot. */
export class Matcher {
  private labs: Float32Array;
  private cache = new Map<number, number>();
  constructor(readonly palette: Rgb[]) {
    this.labs = new Float32Array(palette.length * 3);
    palette.forEach(([r, g, b], i) => this.labs.set(oklab(r, g, b), i * 3));
  }
  nearest(r: number, g: number, b: number): number {
    r = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
    g = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
    b = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
    const key = (r << 16) | (g << 8) | b;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const [L, A, B] = oklab(r, g, b);
    let best = 0;
    let bestD = Infinity;
    const p = this.labs;
    for (let i = 0; i < this.palette.length; i++) {
      const dl = p[i * 3] - L, da = p[i * 3 + 1] - A, db = p[i * 3 + 2] - B;
      const d = dl * dl + da * da + db * db;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (this.cache.size < 1 << 18) this.cache.set(key, best);
    return best;
  }
}

// ---------- reducing a picture to a few colours

type Bin = { lab: [number, number, number]; rgb: Rgb; n: number };

function histogram(img: ImageData): Bin[] {
  const counts = new Map<number, number>();
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].map(([k, n]) => {
    const rgb: Rgb = [k >> 16, (k >> 8) & 255, k & 255];
    return { lab: oklab(...rgb), rgb, n };
  });
}

/**
 * A palette of at most `count` colours that represents the picture: median cut in OKLab to start, then a few rounds
 * of k-means. Pictures with no more colours than that keep theirs exactly. With `merge` (an OKLab distance, about
 * 0.02 is the smallest visible difference), colours closer than that to a more common one are dropped: noisy
 * pictures (JPEG, generated art) otherwise spend the palette on near-copies of one colour.
 */
export function autoPalette(img: ImageData, count: number, merge = 0): Rgb[] {
  const bins = histogram(img);
  if (bins.length === 0) return [[0, 0, 0]];
  if (bins.length <= count && !merge) return bins.sort((a, b) => b.n - a.n).map((b) => b.rgb);
  if (bins.length <= count) return mergeClose(bins.map((b) => ({ ...b })), merge);

  // Median cut: split the box with the widest weighted spread until there are enough boxes.
  let boxes: Bin[][] = [bins];
  while (boxes.length < count) {
    let pick = -1, axis = 0, widest = -1;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      for (let a = 0; a < 3; a++) {
        let lo = Infinity, hi = -Infinity;
        for (const b of box) {
          lo = Math.min(lo, b.lab[a]);
          hi = Math.max(hi, b.lab[a]);
        }
        const n = box.reduce((s, b) => s + b.n, 0);
        const spread = (hi - lo) * Math.sqrt(n);
        if (spread > widest) {
          widest = spread;
          pick = i;
          axis = a;
        }
      }
    });
    if (pick < 0) break;
    const box = boxes[pick].sort((a, b) => a.lab[axis] - b.lab[axis]);
    const half = box.reduce((s, b) => s + b.n, 0) / 2;
    let acc = 0, cut = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i].n;
      if (acc >= half) {
        cut = i + 1;
        break;
      }
    }
    boxes = [...boxes.slice(0, pick), box.slice(0, cut), box.slice(cut), ...boxes.slice(pick + 1)];
  }

  // k-means on the colour histogram, from the boxes' weighted centres.
  let centres = boxes.map((box) => {
    const n = box.reduce((s, b) => s + b.n, 0);
    return [0, 1, 2].map((a) => box.reduce((s, b) => s + b.lab[a] * b.n, 0) / n) as [number, number, number];
  });
  const owner = new Int32Array(bins.length);
  for (let round = 0; round < 8; round++) {
    bins.forEach((b, i) => {
      let best = 0, bestD = Infinity;
      centres.forEach((c, j) => {
        const d = (c[0] - b.lab[0]) ** 2 + (c[1] - b.lab[1]) ** 2 + (c[2] - b.lab[2]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      });
      owner[i] = best;
    });
    const sums = centres.map(() => [0, 0, 0, 0]);
    bins.forEach((b, i) => {
      const s = sums[owner[i]];
      s[0] += b.lab[0] * b.n;
      s[1] += b.lab[1] * b.n;
      s[2] += b.lab[2] * b.n;
      s[3] += b.n;
    });
    centres = centres.map((c, j) => (sums[j][3] ? [sums[j][0] / sums[j][3], sums[j][1] / sums[j][3], sums[j][2] / sums[j][3]] : c));
  }

  // Each centre becomes the real picture colour closest to it, so the palette holds colours the picture has.
  const picked: Bin[] = [];
  const used = new Set<string>();
  const weight = centres.map(() => 0);
  bins.forEach((b, i) => (weight[owner[i]] += b.n));
  centres.forEach((c, j) => {
    if (!weight[j]) return;
    let best = bins[0], bestD = Infinity;
    for (const b of bins) {
      const d = (c[0] - b.lab[0]) ** 2 + (c[1] - b.lab[1]) ** 2 + (c[2] - b.lab[2]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    const k = best.rgb.join(",");
    if (!used.has(k)) {
      used.add(k);
      picked.push({ lab: best.lab, rgb: best.rgb, n: weight[j] });
    }
  });
  return mergeClose(picked, merge);
}

/** The most common colours first, skipping any within `merge` of one already kept; darkest first at the end. */
function mergeClose(bins: Bin[], merge: number): Rgb[] {
  const kept: Bin[] = [];
  for (const b of bins.sort((x, y) => y.n - x.n)) {
    const close = kept.some((k) => Math.hypot(k.lab[0] - b.lab[0], k.lab[1] - b.lab[1], k.lab[2] - b.lab[2]) < merge);
    if (!close) kept.push(b);
  }
  return kept.sort((a, b) => a.lab[0] - b.lab[0]).map((b) => b.rgb);
}

export type Dither = "none" | "ordered" | "floyd";

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * The picture as palette indexes (row by row from the top), -1 where it is transparent (alpha < 128).
 * `strength` scales the dithering (0-1).
 */
export function mapToPalette(img: ImageData, palette: Rgb[], dither: Dither = "none", strength = 1): Int16Array {
  const { width: w, height: h, data } = img;
  const out = new Int16Array(w * h);
  const m = new Matcher(palette);
  if (dither === "floyd") {
    const buf = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) buf.set([data[i * 4], data[i * 4 + 1], data[i * 4 + 2]], i * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (data[i * 4 + 3] < 128) {
          out[i] = -1;
          continue;
        }
        const r = buf[i * 3], g = buf[i * 3 + 1], b = buf[i * 3 + 2];
        const k = m.nearest(r, g, b);
        out[i] = k;
        const c = palette[k];
        const err = [(r - c[0]) * strength, (g - c[1]) * strength, (b - c[2]) * strength];
        const spread = (dx: number, dy: number, f: number) => {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || xx >= w || yy >= h) return;
          const j = yy * w + xx;
          if (data[j * 4 + 3] < 128) return;
          buf[j * 3] += err[0] * f;
          buf[j * 3 + 1] += err[1] * f;
          buf[j * 3 + 2] += err[2] * f;
        };
        spread(1, 0, 7 / 16);
        spread(-1, 1, 3 / 16);
        spread(0, 1, 5 / 16);
        spread(1, 1, 1 / 16);
      }
    return out;
  }
  // Ordered dithering nudges each pixel by a threshold sized to the palette's typical gap between colours.
  const amp = dither === "ordered" ? (64 / Math.sqrt(Math.max(2, palette.length))) * strength : 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (data[i * 4 + 3] < 128) {
        out[i] = -1;
        continue;
      }
      const t = amp ? (BAYER4[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * amp : 0;
      out[i] = m.nearest(data[i * 4] + t, data[i * 4 + 1] + t, data[i * 4 + 2] + t);
    }
  return out;
}

/** Palette indexes back to a picture. */
export function indexedToImage(idx: Int16Array, w: number, h: number, palette: Rgb[]): ImageData {
  const img = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const k = idx[i];
    if (k < 0) continue;
    const c = palette[k];
    img.data[i * 4] = c[0];
    img.data[i * 4 + 1] = c[1];
    img.data[i * 4 + 2] = c[2];
    img.data[i * 4 + 3] = 255;
  }
  return img;
}

/** Makes the background transparent: every pixel connected to the picture's edge that has the edge's usual colour. */
export function clearBackground(idx: Int16Array, w: number, h: number): Int16Array {
  const out = idx.slice();
  const counts = new Map<number, number>();
  const edge: number[] = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) edge.push(y * w, y * w + w - 1);
  for (const i of edge) if (out[i] >= 0) counts.set(out[i], (counts.get(out[i]) ?? 0) + 1);
  if (counts.size === 0) return out;
  const bg = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const stack = edge.filter((i) => out[i] === bg);
  while (stack.length) {
    const i = stack.pop()!;
    if (out[i] !== bg) continue;
    out[i] = -1;
    const x = i % w, y = (i / w) | 0;
    if (x > 0) stack.push(i - 1);
    if (x < w - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - w);
    if (y < h - 1) stack.push(i + w);
  }
  return out;
}

/** Only the palette colours the picture uses, and the indexes renumbered to match. */
export function compact(idx: Int16Array, palette: Rgb[]): { idx: Int16Array; palette: Rgb[] } {
  const map = new Map<number, number>();
  const pal: Rgb[] = [];
  const out = new Int16Array(idx.length);
  for (let i = 0; i < idx.length; i++) {
    const k = idx[i];
    if (k < 0) {
      out[i] = -1;
      continue;
    }
    let j = map.get(k);
    if (j === undefined) {
      j = pal.length;
      map.set(k, j);
      pal.push(palette[k]);
    }
    out[i] = j;
  }
  return { idx: out, palette: pal };
}

/**
 * The picture's colours grouped by closeness rather than by count: the commonest colour leads a group, every colour
 * within `distance` (OKLab) of a leader joins it, and each group becomes its average. Rare colours that are clearly
 * different (an eye, a buckle) keep their own entry, which k-means would fold into a big neighbour. For pixel art
 * that arrived noisy: JPEG, upscalers, image generators. Falls back to autoPalette when it finds too many groups.
 */
export function clusterPalette(img: ImageData, distance: number, max: number): Rgb[] {
  const bins = histogram(img).sort((a, b) => b.n - a.n);
  const leaders: { lab: [number, number, number]; sum: [number, number, number]; n: number }[] = [];
  for (const b of bins) {
    let home = null;
    let bestD = distance;
    for (const l of leaders) {
      const d = Math.hypot(l.lab[0] - b.lab[0], l.lab[1] - b.lab[1], l.lab[2] - b.lab[2]);
      if (d < bestD) {
        bestD = d;
        home = l;
      }
    }
    if (home) {
      home.sum[0] += b.rgb[0] * b.n;
      home.sum[1] += b.rgb[1] * b.n;
      home.sum[2] += b.rgb[2] * b.n;
      home.n += b.n;
    } else leaders.push({ lab: b.lab, sum: [b.rgb[0] * b.n, b.rgb[1] * b.n, b.rgb[2] * b.n], n: b.n });
  }
  if (leaders.length > max) return autoPalette(img, max, distance / 2);
  return leaders
    .map((l) => l.sum.map((v) => Math.round(v / l.n)) as Rgb)
    .sort((a, b) => oklab(...a)[0] - oklab(...b)[0]);
}
