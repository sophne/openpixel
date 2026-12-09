/* Home ▸ Palettes: every palette the person saved from a file or imported, as cards of swatches. Double-click a name
   (or Rename in its ⋯ menu) to rename it in place; the menu also exports it as a palette file or deletes it. Import
   palette in the header reads a palette file into the library. The list lives in the app (host/palettes.ts). */
import { memo, useEffect, useRef, type ReactElement } from 'react';
import { askConfirm, closeMenus, onMenuButton, toast } from '../kit';
import { nativeAction } from '../lib/host';
import { Icon } from '../lib/icons';
import { changed, store, useStore } from '../lib/store';
import { PALETTE_FORMATS, savedPalettes, takePalettes, type SavedPalette } from '../state/savedPalettes';
import { EmptyState } from './EmptyState';
import { homeTop } from './homePage';

/** The palette whose name is a field right now. */
const palRename = store<{ id: string | null }>({ id: null });
const startRename = (id: string): void => { palRename.id = id; changed(palRename); };

/** Import palette (the header button): a palette file into the library, not into any open file. */
export async function importPaletteToLibrary(): Promise<void> {
  const list = await nativeAction('importPalette', { apply: false });
  if (takePalettes(list)) toast('Palette imported');
}

async function deletePalette(p: SavedPalette): Promise<void> {
  closeMenus();
  const yes = await askConfirm(`Delete “${p.name}”?`, 'The palette is removed from your saved palettes. Files that use its colours keep them.', 'Delete');
  if (yes) takePalettes(await nativeAction('deletePalette', { id: p.id }));
}

function PaletteName({ p }: { p: SavedPalette }): ReactElement {
  const r = useStore(palRename);
  const input = useRef<HTMLInputElement>(null);
  const editing = r.id === p.id;
  useEffect(() => { if (editing && input.current) { input.current.focus(); input.current.select(); } }, [editing]);
  if (!editing) return <div className="t" title="Double-click to rename" onDoubleClick={() => startRename(p.id)}>{p.name}</div>;
  let finished = false;
  const done = async (ok: boolean) => {
    if (finished) return;
    finished = true;
    const v = (input.current?.value ?? '').trim();
    palRename.id = null;
    changed(palRename);
    if (ok && v && v !== p.name) takePalettes(await nativeAction('renamePalette', { id: p.id, name: v }));
  };
  return (
    <div className="t">
      <input ref={input} className="rename" defaultValue={p.name} aria-label="Palette name" spellCheck={false}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); }}
        onBlur={() => { done(true); }} />
    </div>
  );
}

function PaletteCard({ p }: { p: SavedPalette }): ReactElement {
  const menu = `pal-menu-${p.id}`;
  return (
    <div className="pal-card" data-id={p.id} role="group" aria-label={`${p.name}, ${p.colors.length} colours`}>
      <div className="pal-swatches" aria-hidden="true">
        {p.colors.slice(0, 64).map((c, i) => <span key={i} style={{ background: c }}></span>)}
      </div>
      <div className="pal-meta">
        <div className="pal-text">
          <PaletteName p={p} />
          <div className="s">{p.colors.length} colour{p.colors.length === 1 ? '' : 's'}</div>
        </div>
        <div className="menu right" id={menu}>
          <button type="button" className="btn small icon" data-menu={menu} title="More" aria-label={`More for ${p.name}`} onClick={onMenuButton}>
            <Icon name="ellipsis" />
          </button>
          <div className="menu-list">
            <div data-pal="rename" onClick={() => { closeMenus(); startRename(p.id); }}><Icon name="pencil" />Rename</div>
            <hr />
            {PALETTE_FORMATS.map(([format, label]) => (
              <div key={format} data-pal={`export-${format}`} onClick={() => { closeMenus(); nativeAction('exportSavedPalette', { id: p.id, format }); }}>
                <Icon name="download" />Export as {label}
              </div>
            ))}
            <hr />
            <div data-pal="delete" className="danger" onClick={() => { deletePalette(p); }}><Icon name="trash-2" />Delete</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** #home-palettes-wrap: shown while Home ▸ Palettes is the page. Mounted by library/Home. */
export const PalettesList = memo(function PalettesList(): ReactElement {
  const { palettesView } = useStore(homeTop);
  const { list } = useStore(savedPalettes);
  return (
    <div id="home-palettes-wrap" hidden={!palettesView}>
      {list && list.length
        ? <div id="home-palettes" className="pal-grid">{list.map((p) => <PaletteCard key={p.id} p={p} />)}</div>
        : list ? <EmptyState art="files" text="No palettes yet. Import a palette file (GIMP, Lospec, JASC, Paint.NET, PNG or GIF), or save a file's palette from the ⋯ menu in the editor's Colour section." /> : null}
    </div>
  );
});
