/* Saved palettes and palette files, in the Colour section: the ⋯ menu next to the preset list (save, import, export,
   manage), the saved palettes at the top of that list, and the dialog that renames and deletes them. The library
   itself lives in the app (host/palettes.ts); the open file's palette changes through the engine like any edit. */
import { type ReactElement } from 'react';
import { askConfirm, askName, Modal, onMenuButton, openModal, toast } from '../kit';
import { nativeAction } from '../lib/host';
import { Icon } from '../lib/icons';
import { changed, store, useStore } from '../lib/store';
import { PRESETS } from '../state/palettes';
import { S } from '../state/ui';

export interface SavedPalette { id: string; name: string; colors: string[]; created: number }

/** The saved palettes, newest first; null until the app has been asked. */
export const savedPalettes = store({ list: null as SavedPalette[] | null });

/** Palette files the menu saves, in its order: [format, label]. */
export const PALETTE_FORMATS: [string, string][] = [
  ['gpl', 'GIMP palette (.gpl)'], ['hex', 'Lospec hex (.hex)'], ['pal', 'JASC palette (.pal)'], ['txt', 'Paint.NET (.txt)'], ['png', 'PNG strip (.png)'],
];

const SAVED = 'saved:';

function take(list: unknown): void {
  if (!Array.isArray(list)) return;
  savedPalettes.list = list as SavedPalette[];
  changed(savedPalettes);
}

export async function loadPalettes(): Promise<void> {
  take(await nativeAction('palettes').catch(() => null));
}

/** The #preset list: saved palettes first (marked), then the presets. */
export function presetOptions(list: SavedPalette[] | null): { value: string; label: string; colors?: string[] }[] {
  const saved = (list ?? []).map((p) => ({ value: SAVED + p.id, label: `★ ${p.name}`, colors: p.colors.slice(0, 8) }));
  return [...saved, ...PRESETS];
}

/** A row of #preset was chosen: a saved palette (through the app) or a preset (through the engine). */
export async function choosePreset(value: string, setPreset: (preset: string) => void): Promise<void> {
  if (!value.startsWith(SAVED)) { setPreset(value); return; }
  const ok = await nativeAction('applyPalette', { id: value.slice(SAVED.length) });
  if (ok !== true) { toast('That palette is no longer saved'); loadPalettes(); }
}

export async function savePalette(): Promise<void> {
  const name = await askName('Save palette', 'Save', S.name || 'Palette', 'Palette name');
  if (!name) return;
  const list = await nativeAction('savePalette', { name });
  if (Array.isArray(list)) { take(list); toast(`Saved “${name}” to your palettes`); }
}

export async function importPalette(): Promise<void> {
  const list = await nativeAction('importPalette');
  if (Array.isArray(list)) { take(list); toast('Palette imported and saved'); }
}

export function exportPalette(format: string): void {
  nativeAction('exportPalette', { format });
}

export async function managePalettes(): Promise<void> {
  if (savedPalettes.list === null) await loadPalettes();
  openModal('#palettes-dialog');
}

async function renamePalette(p: SavedPalette): Promise<void> {
  const name = await askName('Rename palette', 'Rename', p.name, 'Palette name');
  if (name && name !== p.name) take(await nativeAction('renamePalette', { id: p.id, name }));
  openModal('#palettes-dialog');
}

async function deletePalette(p: SavedPalette): Promise<void> {
  const yes = await askConfirm(`Delete “${p.name}”?`, 'The palette is removed from your saved palettes. Files that use its colours keep them.', 'Delete');
  if (yes) take(await nativeAction('deletePalette', { id: p.id }));
  openModal('#palettes-dialog');
}

/** The ⋯ button and its menu, next to #preset. */
export function PaletteMenu(): ReactElement {
  return (
    <div className="menu right" id="palette-menu">
      <button className="btn small icon" data-menu="palette-menu" title="Palette files and saved palettes" aria-label="Palette menu" onClick={onMenuButton}>
        <Icon name="ellipsis" />
      </button>
      <div className="menu-list">
        <div data-palette="save" onClick={() => { savePalette(); }}><Icon name="save" />Save palette…</div>
        <div data-palette="import" onClick={() => { importPalette(); }}><Icon name="upload" />Import palette file…</div>
        <hr />
        {PALETTE_FORMATS.map(([format, label]) => (
          <div key={format} data-palette={`export-${format}`} onClick={() => exportPalette(format)}><Icon name="download" />Export as {label}</div>
        ))}
        <hr />
        <div data-palette="manage" onClick={() => { managePalettes(); }}><Icon name="list" />Manage saved palettes…</div>
      </div>
    </div>
  );
}

/** #palettes-dialog: every saved palette with its colours, to rename or delete. */
export function PalettesDialog(): ReactElement {
  const { list } = useStore(savedPalettes);
  return (
    <Modal id="palettes-dialog" labelledBy="palettes-title" width={460}>
      <header id="palettes-title">Saved palettes</header>
      <div className="content saved-palettes">
        {list && list.length ? list.map((p) => (
          <div className="sp-row" key={p.id} data-id={p.id}>
            <div className="sp-text">
              <div className="sp-name">{p.name}</div>
              <div className="sp-swatches" aria-hidden="true">
                {p.colors.slice(0, 32).map((c, i) => <span key={i} style={{ background: c }}></span>)}
              </div>
            </div>
            <span className="muted mono sp-count">{p.colors.length}</span>
            <button className="btn small icon" title="Rename" aria-label={`Rename ${p.name}`} onClick={() => { renamePalette(p); }}><Icon name="pencil" /></button>
            <button className="btn small icon" title="Delete" aria-label={`Delete ${p.name}`} onClick={() => { deletePalette(p); }}><Icon name="trash-2" /></button>
          </div>
        )) : <p className="muted sp-empty">No saved palettes yet. Use “Save palette…” or “Import palette file…” in the Colour section’s ⋯ menu.</p>}
      </div>
      <footer>
        <button className="btn" onClick={() => { importPalette(); }}>Import…</button>
        <span className="spacer"></span>
        <button className="btn primary" data-close="">Done</button>
      </footer>
    </Modal>
  );
}
