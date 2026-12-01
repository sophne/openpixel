// Writes .openpixel files from the free tools, so a result opens in the desktop app ready to edit: one layer, one
// frame per animation frame, the colours as the palette. Same format the app saves (JSON, cels as raw DEFLATE).

import { base64, storedDeflate } from "@/lib/pixel-icon-render";
import { autoPalette, mapToPalette, rgbToHex, type Rgb } from "@/lib/tools/color";

/** The app's limits: 256 pixels a side, 255 colours, 1024 frames. */
export const OP_MAX_SIZE = 256;
export const OP_MAX_COLORS = 255;
export const OP_MAX_FRAMES = 1024;

export type OpenPixelInput = {
  name: string;
  width: number;
  height: number;
  palette: Rgb[];
  /** Per frame: palette indexes row by row from the top, -1 for transparent. */
  frames: Int16Array[];
  /** Per frame, in milliseconds. */
  durations?: number[];
};

/** Why a picture can't become an .openpixel file, or null when it can. */
export function openPixelProblem(width: number, height: number, frames = 1): string | null {
  if (width > OP_MAX_SIZE || height > OP_MAX_SIZE)
    return `OpenPixel files are at most ${OP_MAX_SIZE}×${OP_MAX_SIZE} pixels; this is ${width}×${height}.`;
  if (frames > OP_MAX_FRAMES) return `OpenPixel files hold at most ${OP_MAX_FRAMES} frames.`;
  return null;
}

export function toOpenPixelFile({ name, width, height, palette, frames, durations }: OpenPixelInput): string {
  const cels = frames.map((idx, f) => {
    const cells = new Uint8Array(width * height);
    // Cells run x fastest, then y from the bottom row up; 0 is empty, so palette colour i is cell value i + 1.
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const v = idx[y * width + x];
        cells[(height - 1 - y) * width + x] = v < 0 ? 0 : v + 1;
      }
    return { data: base64(storedDeflate(cells)), encoding: "zlib-base64", frame: f, layer: 0 };
  });
  const file = {
    cels,
    format: "openpixel",
    frames: frames.map((_, f) => ({ duration: Math.max(1, Math.round(durations?.[f] ?? 100)) })),
    layers: [{ locked: false, name: "Layer 1", visible: true }],
    name,
    palette: ["transparent", ...palette.slice(0, OP_MAX_COLORS).map(rgbToHex)],
    size: [width, height, 1],
    version: 1,
  };
  return JSON.stringify(file, null, 2) + "\n";
}

/**
 * Pictures (one per frame, same size) as an .openpixel file: their exact colours when there are at most 255,
 * otherwise the closest 255.
 */
export function imagesToOpenPixel(name: string, images: ImageData[], durations?: number[]): string {
  const { width, height } = images[0];
  const strip = new ImageData(width, height * images.length);
  images.forEach((img, i) => strip.data.set(img.data, i * img.data.length));
  const palette = autoPalette(strip, OP_MAX_COLORS);
  const frames = images.map((img) => mapToPalette(img, palette));
  return toOpenPixelFile({ name, width, height, palette, frames, durations });
}

/** A file name from what the visitor uploaded: "My Photo.jpg" → "my-photo". */
export function baseName(file: string | undefined, fallback: string): string {
  const s = (file ?? "").replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return s.slice(0, 60) || fallback;
}
