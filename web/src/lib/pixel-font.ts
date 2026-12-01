// OpenPixel Sans and Serif as the page draws them: text and single characters from the fonts' own glyph bitmaps
// (public/fonts/glyphs.json, written by scripts/fonts/build.py), as SVG paths with the pixel icons' classes, so the
// same CSS colours (--pi-stroke for the letters, --pi-outline for the border) and data-pi-border="off" apply.
// Nothing here touches the DOM, so it renders on the server too.

export type Glyph = { adv: number; x: number; y: number; rows: string[] };
export type FontData = {
  family: string;
  grid: number;
  ascent: number;
  descent: number;
  glyphs: Record<string, Glyph>;
  /** Unicode names, for the library's details. */
  names?: Record<string, string>;
};
export type Family = "sans" | "serif";
export type Fonts = Record<Family, FontData>;

/** Pixels to the em: the fonts are sharp at font sizes that are whole multiples of it. */
export const GRID = 32;

export const FAMILY_NAME: Record<Family, string> = { sans: "OpenPixel Sans", serif: "OpenPixel Serif" };

/** The file name of a style, as build.py writes it (.ttf and .woff2). */
export const fontFile = (family: Family, border: boolean) =>
  `OpenPixel${family === "sans" ? "Sans" : "Serif"}-${border ? "Border" : "Regular"}`;

/** The groups the library sorts characters into, in order. */
export const CHAR_SETS = [
  { id: "upper", title: "Uppercase", test: (c: string) => /^[A-Z]$/.test(c) },
  { id: "lower", title: "Lowercase", test: (c: string) => /^[a-z]$/.test(c) },
  { id: "digits", title: "Numbers", test: (c: string) => /^[0-9]$/.test(c) },
  { id: "accents", title: "Accented letters", test: (c: string) => /^\p{L}$/u.test(c) && !/^[A-Za-z]$/.test(c) },
  { id: "symbols", title: "Punctuation and symbols", test: (c: string) => !/^[\p{L}0-9\s]$/u.test(c) },
] as const;
export type CharSet = (typeof CHAR_SETS)[number]["id"];

/** The characters a font draws (not the spaces), in the order of the sets. */
export function characters(font: FontData): string[] {
  const all = Object.keys(font.glyphs).filter((c) => c.trim() && font.glyphs[c].rows.length);
  return CHAR_SETS.flatMap((s) => all.filter((c) => s.test(c)));
}

export const setOf = (c: string): CharSet => CHAR_SETS.find((s) => s.test(c))?.id ?? "symbols";

export const codepoint = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;

export type Masks = { W: number; H: number; fill: Uint8Array; ring: Uint8Array };

/**
 * Text as two masks, one byte per font pixel: the letters, and the border one pixel around them (up, down, left
 * and right). With `border`, every letter is a pixel wider on both sides, as in the Border fonts, so borders never
 * cover a neighbour. Lines stack at the font's own line height.
 */
export function compose(font: FontData, text: string, border: boolean): Masks {
  const pad = border ? 1 : 0;
  const lineH = font.ascent + font.descent + 2 * pad;
  const lines = text.split("\n");
  const glyphOf = (ch: string) => font.glyphs[ch] ?? font.glyphs["?"];
  const widths = lines.map((l) => [...l].reduce((w, ch) => w + glyphOf(ch).adv + 2 * pad, 0));
  const W = Math.max(1, ...widths);
  const H = Math.max(1, lineH * lines.length);
  const fill = new Uint8Array(W * H);
  lines.forEach((line, li) => {
    let x = 0;
    const base = li * lineH + pad + font.ascent;
    for (const ch of line) {
      const g = glyphOf(ch);
      g.rows.forEach((row, r) => {
        const Y = base - g.y + r;
        if (Y < 0 || Y >= H) return;
        for (let c = 0; c < row.length; c++) {
          const X = x + pad + g.x + c;
          if (row[c] === "1" && X >= 0 && X < W) fill[Y * W + X] = 1;
        }
      });
      x += g.adv + 2 * pad;
    }
  });
  const ring = new Uint8Array(W * H);
  if (border)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (fill[i]) continue;
        if (
          (x > 0 && fill[i - 1]) ||
          (x < W - 1 && fill[i + 1]) ||
          (y > 0 && fill[i - W]) ||
          (y < H - 1 && fill[i + W])
        )
          ring[i] = 1;
      }
  return { W, H, fill, ring };
}

/** An SVG path of the set pixels, one rectangle per horizontal run. */
export function runs(m: Uint8Array, W: number, H: number): string {
  let d = "";
  for (let y = 0; y < H; y++) {
    let x = 0;
    while (x < W) {
      if (m[y * W + x]) {
        const s = x;
        while (x < W && m[y * W + x]) x++;
        d += `M${s} ${y}h${x - s}v1h${s - x}z`;
      } else x++;
    }
  }
  return d;
}

export type TextPaths = { w: number; h: number; fill: string; ring: string };

/** Text as SVG paths: always with the border drawn, so CSS can show or hide it without a redraw. */
export function textPaths(font: FontData, text: string): TextPaths {
  const m = compose(font, text, true);
  return { w: m.W, h: m.H, fill: runs(m.fill, m.W, m.H), ring: runs(m.ring, m.W, m.H) };
}

/** The masks as an SVG file in the given colours, `scale` screen pixels to a font pixel. */
export function toSvg(m: Masks, color: string, borderColor: string | null, scale = 1) {
  const ring = borderColor ? `<path fill="${borderColor}" d="${runs(m.ring, m.W, m.H)}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${m.W} ${m.H}" width="${m.W * scale}" height="${m.H * scale}" shape-rendering="crispEdges">${ring}<path fill="${color}" d="${runs(m.fill, m.W, m.H)}"/></svg>`;
}
