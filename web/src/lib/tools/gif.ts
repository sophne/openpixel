// Animated GIFs in the browser, with no library: a decoder that plays frames the way browsers do (disposal,
// transparency, interlacing), and an encoder that keeps every frame's own delay.

import { Matcher, autoPalette, type Rgb } from "@/lib/tools/color";

export type GifFrame = { image: ImageData; /** milliseconds */ delay: number };

export function isGif(bytes: Uint8Array): boolean {
  return bytes.length > 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
}

function lzwDecode(minSize: number, data: Uint8Array, pixels: number): Uint8Array {
  const out = new Uint8Array(pixels);
  const clear = 1 << minSize, eoi = clear + 1;
  const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096);
  const stack = new Uint8Array(4097);
  for (let i = 0; i < clear; i++) {
    prefix[i] = -1;
    suffix[i] = i;
    first[i] = i;
  }
  let size = minSize + 1, mask = (1 << size) - 1, next = eoi + 1, old = -1;
  let bits = 0, acc = 0, pos = 0, o = 0;
  while (o < pixels) {
    while (bits < size) {
      if (pos >= data.length) return out;
      acc |= data[pos++] << bits;
      bits += 8;
    }
    const code = acc & mask;
    acc >>>= size;
    bits -= size;
    if (code === clear) {
      size = minSize + 1;
      mask = (1 << size) - 1;
      next = eoi + 1;
      old = -1;
      continue;
    }
    if (code === eoi) break;
    let sp = 0, c = code;
    if (old === -1) {
      out[o++] = suffix[code];
      old = code;
      continue;
    }
    if (code >= next) {
      stack[sp++] = first[old];
      c = old;
    }
    while (c >= clear && sp < 4096) {
      stack[sp++] = suffix[c];
      c = prefix[c];
    }
    stack[sp++] = c;
    if (next < 4096) {
      prefix[next] = old;
      suffix[next] = c;
      first[next] = first[old];
      next++;
      if ((next & mask) === 0 && next < 4096) {
        size++;
        mask = (1 << size) - 1;
      }
    }
    while (sp > 0 && o < pixels) out[o++] = stack[--sp];
    old = code;
  }
  return out;
}

/** Every frame of a GIF as a full picture, the way it shows on screen. Throws on a file that isn't a GIF. */
export function decodeGif(bytes: Uint8Array, maxFrames = 1024): GifFrame[] {
  if (!isGif(bytes)) throw new Error("Not a GIF file");
  let p = 6;
  const u16 = () => {
    const v = bytes[p] | (bytes[p + 1] << 8);
    p += 2;
    return v;
  };
  const W = u16(), H = u16();
  if (!W || !H || W * H > 4096 * 4096) throw new Error("This GIF is too large");
  const flags = bytes[p++];
  p += 2; // background colour, aspect
  const readTable = (n: number) => {
    const t = bytes.subarray(p, p + n * 3);
    p += n * 3;
    return t;
  };
  const global = flags & 0x80 ? readTable(1 << ((flags & 7) + 1)) : null;
  const screen = new Uint8ClampedArray(W * H * 4);
  const frames: GifFrame[] = [];
  let delay = 0, transparent = -1, disposal = 0;
  while (p < bytes.length && frames.length < maxFrames) {
    const block = bytes[p++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = bytes[p++];
      if (label === 0xf9 && bytes[p] >= 4) {
        const f = bytes[p + 1];
        disposal = (f >> 2) & 7;
        delay = (bytes[p + 2] | (bytes[p + 3] << 8)) * 10;
        transparent = f & 1 ? bytes[p + 4] : -1;
      }
      while (p < bytes.length && bytes[p] !== 0) p += bytes[p] + 1;
      p++;
      continue;
    }
    if (block !== 0x2c) break;
    const x = u16(), y = u16(), w = u16(), h = u16();
    const f = bytes[p++];
    const table = f & 0x80 ? readTable(1 << ((f & 7) + 1)) : global;
    const interlaced = (f & 0x40) !== 0;
    const minSize = bytes[p++];
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (p < bytes.length && bytes[p] !== 0) {
      const n = bytes[p];
      chunks.push(bytes.subarray(p + 1, p + 1 + n));
      total += n;
      p += n + 1;
    }
    p++;
    const data = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
      data.set(c, o);
      o += c.length;
    }
    const idx = lzwDecode(Math.min(11, Math.max(2, minSize)), data, w * h);
    const before = disposal === 3 ? screen.slice() : null;
    // Interlaced rows arrive in four passes.
    const rowOrder: number[] = [];
    if (interlaced) {
      for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let r = start; r < h; r += step) rowOrder.push(r);
    } else for (let r = 0; r < h; r++) rowOrder.push(r);
    if (table)
      rowOrder.forEach((row, k) => {
        const sy = y + row;
        if (sy >= H) return;
        for (let c = 0; c < w; c++) {
          const sx = x + c;
          if (sx >= W) continue;
          const v = idx[k * w + c];
          if (v === transparent || v * 3 + 2 >= table.length) continue;
          const i = (sy * W + sx) * 4;
          screen[i] = table[v * 3];
          screen[i + 1] = table[v * 3 + 1];
          screen[i + 2] = table[v * 3 + 2];
          screen[i + 3] = 255;
        }
      });
    // Browsers show 0 and 10 ms delays as 100 ms; so do we, so the timing matches what people see.
    frames.push({ image: new ImageData(screen.slice(), W, H), delay: delay <= 10 ? 100 : delay });
    if (disposal === 2)
      for (let r = y; r < Math.min(H, y + h); r++) screen.fill(0, (r * W + x) * 4, (r * W + Math.min(W, x + w)) * 4);
    else if (disposal === 3 && before) screen.set(before);
    delay = 0;
    transparent = -1;
    disposal = 0;
  }
  if (!frames.length) throw new Error("This GIF has no frames");
  return frames;
}

// ---------- encoding

class Bytes {
  buf = new Uint8Array(1 << 16);
  n = 0;
  push(...v: number[]) {
    for (const b of v) this.byte(b);
  }
  byte(b: number) {
    if (this.n === this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.n++] = b;
  }
  u16(v: number) {
    this.byte(v & 255);
    this.byte((v >> 8) & 255);
  }
  bytes(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.n);
  }
}

function lzwEncode(out: Bytes, minSize: number, idx: Uint8Array) {
  out.byte(minSize);
  const clear = 1 << minSize, eoi = clear + 1;
  let size = minSize + 1, next = eoi + 1;
  let acc = 0, bits = 0;
  const block: number[] = [];
  const emit = (code: number) => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) {
      block.push(acc & 255);
      acc >>>= 8;
      bits -= 8;
      if (block.length === 255) {
        out.byte(255);
        out.push(...block);
        block.length = 0;
      }
    }
  };
  let dict = new Map<number, number>();
  emit(clear);
  let cur = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const k = idx[i];
    const key = (cur << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) {
      cur = hit;
      continue;
    }
    emit(cur);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << size && size < 12) size++;
    } else {
      emit(clear);
      dict = new Map();
      size = minSize + 1;
      next = eoi + 1;
    }
    cur = k;
  }
  emit(cur);
  emit(eoi);
  if (bits > 0) block.push(acc & 255);
  for (let i = 0; i < block.length; i += 255) {
    const part = block.slice(i, i + 255);
    out.byte(part.length);
    out.push(...part);
  }
  out.byte(0);
}

/** The colours of all frames: exact when they fit in a GIF's 255 (plus transparency), reduced otherwise. */
function framePalette(frames: ImageData[]): Rgb[] {
  const seen = new Set<number>();
  for (const f of frames) {
    const s = new Uint32Array(f.data.buffer, f.data.byteOffset, f.width * f.height);
    for (let i = 0; i < s.length; i++) {
      if (s[i] >>> 24 < 128) continue;
      seen.add(s[i] & 0xffffff);
      if (seen.size > 255) break;
    }
    if (seen.size > 255) break;
  }
  if (seen.size <= 255) return [...seen].map((v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255]);
  // Too many: build a palette from all frames side by side (sampled, to stay quick).
  const step = Math.max(1, Math.ceil(frames.length / 16));
  const sample = frames.filter((_, i) => i % step === 0);
  const strip = new ImageData(sample[0].width, sample[0].height * sample.length);
  sample.forEach((f, i) => strip.data.set(f.data, i * f.data.length));
  return autoPalette(strip, 255);
}

/**
 * An animated GIF that loops forever. Index 0 is transparent; frames are whole pictures (disposal "restore to
 * background"), so transparent areas stay transparent from frame to frame.
 */
export function encodeGif(frames: GifFrame[]): Uint8Array<ArrayBuffer> {
  const W = frames[0].image.width, H = frames[0].image.height;
  const palette = framePalette(frames.map((f) => f.image));
  const matcher = new Matcher(palette);
  const colors = palette.length + 1;
  let bitsN = 1;
  while (1 << bitsN < colors) bitsN++;
  const tableSize = 1 << bitsN;
  const out = new Bytes();
  out.push(...[..."GIF89a"].map((c) => c.charCodeAt(0)));
  out.u16(W);
  out.u16(H);
  out.push(0x80 | 0x70 | (bitsN - 1), 0, 0);
  out.push(0, 0, 0);
  for (let i = 1; i < tableSize; i++) {
    const c = palette[i - 1] ?? [0, 0, 0];
    out.push(c[0], c[1], c[2]);
  }
  // Loop forever (NETSCAPE2.0).
  out.push(0x21, 0xff, 11, ...[..."NETSCAPE2.0"].map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0);
  const idx = new Uint8Array(W * H);
  for (const f of frames) {
    const s = new Uint32Array(f.image.data.buffer, f.image.data.byteOffset, W * H);
    for (let i = 0; i < s.length; i++) {
      const v = s[i];
      idx[i] = v >>> 24 < 128 ? 0 : matcher.nearest(v & 255, (v >> 8) & 255, (v >> 16) & 255) + 1;
    }
    out.push(0x21, 0xf9, 4, (2 << 2) | 1);
    out.u16(Math.max(2, Math.round(f.delay / 10)));
    out.push(0, 0);
    out.push(0x2c);
    out.u16(0);
    out.u16(0);
    out.u16(W);
    out.u16(H);
    out.byte(0);
    lzwEncode(out, Math.max(2, bitsN), idx);
  }
  out.byte(0x3b);
  return out.bytes();
}
