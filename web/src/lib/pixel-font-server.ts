// The fonts' glyph data for server-rendered pages (the /fonts landing), read once from public/fonts/glyphs.json.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Fonts } from "@/lib/pixel-font";

let cache: Fonts | null = null;

export function fonts(): Fonts {
  cache ??= JSON.parse(readFileSync(join(process.cwd(), "public", "fonts", "glyphs.json"), "utf8")) as Fonts;
  return cache;
}
