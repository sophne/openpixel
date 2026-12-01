// Sprite sheets: packing frames into a grid, cutting a sheet into frames, and the data files game engines read.

import { blit, crop } from "@/lib/tools/raster";

export type Frame = { image: ImageData; delay: number };
export type Cell = { x: number; y: number; w: number; h: number };

/** Frames of different sizes are centred in cells as big as the largest. */
export function cellSize(frames: Frame[]): [number, number] {
  return [Math.max(...frames.map((f) => f.image.width)), Math.max(...frames.map((f) => f.image.height))];
}

/** Packs frames left to right, top to bottom. */
export function packSheet(frames: Frame[], columns: number, padding: number): { sheet: ImageData; cells: Cell[] } {
  const [w, h] = cellSize(frames);
  const cols = Math.max(1, Math.min(columns, frames.length));
  const rows = Math.ceil(frames.length / cols);
  const sheet = new ImageData(cols * w + (cols - 1) * padding, rows * h + (rows - 1) * padding);
  const cells = frames.map((f, i) => {
    const x = (i % cols) * (w + padding), y = Math.floor(i / cols) * (h + padding);
    blit(sheet, f.image, x + Math.floor((w - f.image.width) / 2), y + Math.floor((h - f.image.height) / 2));
    return { x, y, w, h };
  });
  return { sheet, cells };
}

export type Slice = { w: number; h: number; ox: number; oy: number; gap: number };

/** The cells of a sheet for a frame size, a start offset and the gap between frames. */
export function sliceCells(sheetW: number, sheetH: number, s: Slice): Cell[] {
  const cells: Cell[] = [];
  if (s.w < 1 || s.h < 1) return cells;
  for (let y = s.oy; y + s.h <= sheetH; y += s.h + s.gap)
    for (let x = s.ox; x + s.w <= sheetW; x += s.w + s.gap) {
      cells.push({ x, y, w: s.w, h: s.h });
      if (cells.length >= 1024) return cells;
    }
  return cells;
}

const empty = (img: ImageData) => {
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  for (let i = 0; i < s.length; i++) if (s[i] >>> 24 !== 0) return false;
  return true;
};

export function cutFrames(sheet: ImageData, cells: Cell[], delay: number, skipEmpty: boolean): Frame[] {
  return cells
    .map((c) => crop(sheet, c.x, c.y, c.w, c.h))
    .filter((img) => !(skipEmpty && empty(img)))
    .map((image) => ({ image, delay }));
}

/**
 * A good first guess at a sheet's frames. A strip (width a whole multiple of height, or the other way) is cut into
 * squares; otherwise fully transparent columns and rows between frames give the grid.
 */
export function guessSlice(sheet: ImageData): Slice {
  const { width: W, height: H } = sheet;
  if (W > H && W % H === 0) return { w: H, h: H, ox: 0, oy: 0, gap: 0 };
  if (H > W && H % W === 0) return { w: W, h: W, ox: 0, oy: 0, gap: 0 };
  const s = new Uint32Array(sheet.data.buffer, sheet.data.byteOffset, W * H);
  const clearCol = (x: number) => {
    for (let y = 0; y < H; y++) if (s[y * W + x] >>> 24) return false;
    return true;
  };
  const clearRow = (y: number) => {
    for (let x = 0; x < W; x++) if (s[y * W + x] >>> 24) return false;
    return true;
  };
  // Runs of content between clear lines; the most common run length is the frame size.
  const runs = (n: number, clear: (i: number) => boolean) => {
    const out: number[] = [];
    let start = -1;
    for (let i = 0; i <= n; i++) {
      const c = i === n || clear(i);
      if (!c && start < 0) start = i;
      if (c && start >= 0) {
        out.push(i - start);
        start = -1;
      }
    }
    return out;
  };
  const mode = (xs: number[]) => {
    const m = new Map<number, number>();
    xs.forEach((x) => m.set(x, (m.get(x) ?? 0) + 1));
    return [...m].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  const cw = runs(W, clearCol), rh = runs(H, clearRow);
  if (cw.length > 1 || rh.length > 1) {
    // Frames with gutters: the pitch from the frame count, so frames keep their own empty margins.
    const cols = cw.length, rows = rh.length;
    const w = Math.floor(W / cols), h = Math.floor(H / rows);
    const mw = mode(cw) ?? w, mh = mode(rh) ?? h;
    if (cols > 1 && W % cols === 0 && rows >= 1 && H % rows === 0) return { w, h, ox: 0, oy: 0, gap: 0 };
    return { w: mw, h: mh, ox: 0, oy: 0, gap: 0 };
  }
  return { w: Math.min(W, H), h: Math.min(W, H), ox: 0, oy: 0, gap: 0 };
}

/** The frame list as Aseprite's JSON ("hash" layout), which Phaser, PixiJS and many engine importers read. */
export function asepriteJson(image: string, sheetW: number, sheetH: number, cells: Cell[], delays: number[], name: string): string {
  const frames: Record<string, unknown> = {};
  cells.forEach((c, i) => {
    frames[`${name} ${i}.png`] = {
      frame: { x: c.x, y: c.y, w: c.w, h: c.h },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: c.w, h: c.h },
      sourceSize: { w: c.w, h: c.h },
      duration: Math.round(delays[i] ?? 100),
    };
  });
  return (
    JSON.stringify(
      {
        frames,
        meta: {
          app: "https://openpixel.dev/tools/sprite-sheet",
          version: "1.0",
          image,
          format: "RGBA8888",
          size: { w: sheetW, h: sheetH },
          scale: "1",
          frameTags: [{ name, from: 0, to: Math.max(0, cells.length - 1), direction: "forward" }],
        },
      },
      null,
      2,
    ) + "\n"
  );
}

/**
 * A Godot 4 SpriteFrames resource for the sheet (save it next to the PNG in the project). Godot plays frames at
 * `speed` frames a second, each for `duration` of those steps: the shortest delay sets the speed.
 */
export function godotSpriteFrames(image: string, cells: Cell[], delays: number[], name: string): string {
  const base = Math.max(1, Math.min(...delays.map((d) => d || 100)));
  // Godot's numbers are floats: always with a decimal point.
  const float = (v: number) => {
    const s = String(Math.round(v * 1000) / 1000);
    return s.includes(".") ? s : `${s}.0`;
  };
  const fps = float(1000 / base);
  const subs = cells
    .map((c, i) => `[sub_resource type="AtlasTexture" id="AtlasTexture_${i}"]\natlas = ExtResource("1_sheet")\nregion = Rect2(${c.x}, ${c.y}, ${c.w}, ${c.h})\n`)
    .join("\n");
  const frames = cells
    .map((_, i) => `{\n"duration": ${float((delays[i] || 100) / base)},\n"texture": SubResource("AtlasTexture_${i}")\n}`)
    .join(", ");
  return `[gd_resource type="SpriteFrames" load_steps=${cells.length + 2} format=3]

[ext_resource type="Texture2D" path="res://${image}" id="1_sheet"]

${subs}
[resource]
animations = [{
"frames": [${frames}],
"loop": true,
"name": &"${name.replace(/[^a-z0-9_-]/gi, "_")}",
"speed": ${fps}
}]
`;
}
