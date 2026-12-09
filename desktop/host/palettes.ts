/* Saved palettes: the person's own library of palettes, kept between launches and shared by every file
   (palettes.json beside recents.json). The editor's palette menu lists them, saves the open file's palette into
   it, and applies one to the open file. Palette files (.gpl, .hex, .pal, .txt, .png) are read and written by the
   engine (import_palette / export_palette); an imported file is also kept here, under its file's name. */
import type { Platform } from './platform';
import { newUUID, obj, text } from './util';

export interface SavedPalette { id: string; name: string; colors: string[]; created: number }

/** Most palettes kept; the oldest go first. */
export const MAX_PALETTES = 200;
const HEX = /^#[0-9a-f]{6}$/;

/** A palette's name as it is kept: one line, at most 60 characters, never empty. */
export function paletteName(name: string | undefined, fallback = 'Palette'): string {
  const clean = (name ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return clean || fallback;
}

/** Colours as kept: lowercase #rrggbb, 1-255 of them. Null when the list is not that. */
export function paletteColors(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > 255) return null;
  const out = v.map((c) => (typeof c === 'string' ? c.toLowerCase() : ''));
  return out.every((c) => HEX.test(c)) ? out : null;
}

/** A whole palettes.json, or null when any entry is broken (then the file is left alone and the list starts empty). */
function readPalettes(v: unknown): SavedPalette[] | null {
  if (!Array.isArray(v)) return null;
  const out: SavedPalette[] = [];
  for (const item of v) {
    const p = obj(item);
    const colors = p ? paletteColors(p.colors) : null;
    if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || typeof p.created !== 'number' || !colors) return null;
    out.push({ id: p.id, name: p.name, colors, created: p.created });
  }
  return out;
}

export class Palettes {
  private list: SavedPalette[];
  private readonly file: string;
  private readonly platform: Platform;

  constructor(platform: Platform, folder: string) {
    this.platform = platform;
    this.file = platform.paths.join(folder, 'palettes.json');
    let data: unknown;
    try { data = JSON.parse(text(platform.fs.read(this.file))); } catch { data = undefined; }
    this.list = readPalettes(data) ?? [];
  }

  /** Newest first (the list is kept oldest first, so the last one added wins a tie). */
  listForPage(): SavedPalette[] { return [...this.list].reverse().sort((a, b) => b.created - a.created); }

  get(id: string): SavedPalette | undefined { return this.list.find((p) => p.id === id); }

  /** Keeps a palette; one with the very same colours is renamed and moved to the top instead of kept twice. */
  add(name: string, colors: string[]): SavedPalette {
    const clean = paletteColors(colors);
    if (!clean) throw new Error('A palette needs 1-255 colours');
    const now = this.platform.now();
    const same = this.list.find((p) => p.colors.join() === clean.join());
    if (same) {
      same.name = paletteName(name, same.name);
      same.created = now;
      this.list = [...this.list.filter((p) => p !== same), same];
      this.save();
      return same;
    }
    const p: SavedPalette = { id: newUUID(), name: paletteName(name), colors: clean, created: now };
    this.list.push(p);
    if (this.list.length > MAX_PALETTES) this.list = this.listForPage().slice(0, MAX_PALETTES).reverse();
    this.save();
    return p;
  }

  rename(id: string, name: string): boolean {
    const p = this.get(id);
    if (!p) return false;
    p.name = paletteName(name, p.name);
    this.save();
    return true;
  }

  remove(id: string): boolean {
    const n = this.list.length;
    this.list = this.list.filter((p) => p.id !== id);
    if (this.list.length === n) return false;
    this.save();
    return true;
  }

  private save(): void {
    try {
      this.platform.fs.createDirAll(this.platform.paths.dirname(this.file));
      this.platform.fs.write(this.file, JSON.stringify(this.list));
    } catch {
      // Kept in memory; the next change tries again.
    }
  }
}
