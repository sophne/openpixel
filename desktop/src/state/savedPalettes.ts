/* The saved palettes as the app last listed them (host/palettes.ts keeps them): the editor's Colour section and
   Home ▸ Palettes both show this list. */
import { nativeAction } from '../lib/host';
import { changed, store } from '../lib/store';

export interface SavedPalette { id: string; name: string; colors: string[]; created: number }

/** The saved palettes, newest first; null until the app has been asked. */
export const savedPalettes = store({ list: null as SavedPalette[] | null });

/** Palette files the app writes, in menu order: [format, label]. */
export const PALETTE_FORMATS: [string, string][] = [
  ['gpl', 'GIMP palette (.gpl)'], ['hex', 'Lospec hex (.hex)'], ['pal', 'JASC palette (.pal)'], ['txt', 'Paint.NET (.txt)'], ['png', 'PNG strip (.png)'],
];

/** Keeps a list the app answered with (anything else is ignored). True when it was a list. */
export function takePalettes(list: unknown): boolean {
  if (!Array.isArray(list)) return false;
  savedPalettes.list = list as SavedPalette[];
  changed(savedPalettes);
  return true;
}

export async function loadPalettes(): Promise<void> {
  takePalettes(await nativeAction('palettes').catch(() => null));
}
