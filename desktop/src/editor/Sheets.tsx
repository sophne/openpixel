/* A canvas file's sheets, above the layers: click one to work on it, double-click its name to rename it in place,
   click its size to change it. + asks for the new sheet's name and size (each sheet can have its own); duplicate and
   delete act on the active sheet; the last button shows every sheet at once. Shown only for a canvas. */
import { PeerDots } from './Room';
import { useEffect, useRef, type KeyboardEvent, type ReactElement } from 'react';
import { closeModals, Modal, openModal, pressableProps, Stepper } from '../kit';
import { $ } from '../lib/dom';
import { Icon } from '../lib/icons';
import { changed, store, useStore } from '../lib/store';
import { S } from '../state/ui';
import { sheetsView, tool } from './core';
import { fitCanvas } from './slice';

/** The sheet whose name is a field right now (double-click in the list or on its name on the canvas). */
export const sheetRename = store<{ index: number | null }>({ index: null });
export function renameSheetInPlace(index: number): void {
  sheetRename.index = index;
  changed(sheetRename);
}

function SheetName({ index, name }: { index: number; name: string }): ReactElement {
  const r = useStore(sheetRename);
  const input = useRef<HTMLInputElement>(null);
  const editing = r.index === index;
  useEffect(() => { if (editing && input.current) { input.current.focus(); input.current.select(); } }, [editing]);
  if (!editing) {
    return <span className="lname" title="Double-click to rename" onDoubleClick={(e) => { e.stopPropagation(); renameSheetInPlace(index); }}>{name}</span>;
  }
  let finished = false;
  const done = (ok: boolean) => {
    if (finished) return;
    finished = true;
    const v = (input.current?.value ?? '').trim();
    sheetRename.index = null;
    changed(sheetRename);
    if (ok && v && v !== name) tool('set_sheet', { sheet: index, name: v });
  };
  return (
    <span className="lname">
      <input ref={input} className="rename" defaultValue={name} aria-label="Sheet name" spellCheck={false}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); }}
        onBlur={() => done(true)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} />
    </span>
  );
}

/* ---------------------------------------------------------------- the size dialog: a new sheet, or a sheet's size */
const sheetDialog = store<{ mode: 'add' | 'resize'; index: number }>({ mode: 'add', index: 0 });
const field = (id: string) => $<HTMLInputElement>(id);
function openSheetDialog(mode: 'add' | 'resize', index: number): void {
  const c = S.canvas;
  if (!c) return;
  const s = c.sheets[index] ?? c.sheets[c.active];
  sheetDialog.mode = mode; sheetDialog.index = s.index;
  changed(sheetDialog);
  field('#sd-name').value = mode === 'add' ? `Sheet ${c.sheets.length + 1}` : s.name;
  field('#sd-w').value = String(s.w); field('#sd-h').value = String(s.h);
  openModal('#sheet-dialog');
  setTimeout(() => { const f = field(mode === 'add' ? '#sd-name' : '#sd-w'); f.focus(); f.select(); }, 30);
}
export const addSheet = (): void => openSheetDialog('add', S.canvas ? S.canvas.active : 0);
export const resizeSheet = (index: number): void => openSheetDialog('resize', index);

async function finishSheetDialog(): Promise<void> {
  const clamp = (v: string) => Math.max(1, Math.min(256, parseInt(v, 10) || 32));
  const w = clamp(field('#sd-w').value), h = clamp(field('#sd-h').value), name = field('#sd-name').value.trim();
  closeModals();
  if (sheetDialog.mode === 'add') {
    await tool('add_sheet', { width: w, height: h, ...(name ? { name } : {}) });
    return;
  }
  const i = sheetDialog.index, s = S.canvas?.sheets[i];
  if (!s) return;
  if (name && name !== s.name) await tool('set_sheet', { sheet: i, name });
  if (w !== s.w || h !== s.h) await tool('resize_model', { sheet: i, size_x: w, size_y: h, size_z: 1 });
}

export function SheetDialog(): ReactElement {
  const v = useStore(sheetDialog);
  const enter = (e: KeyboardEvent) => { e.stopPropagation(); if (e.key === 'Enter') finishSheetDialog(); };
  return (
    <Modal id="sheet-dialog" className="newfile" labelledBy="sheet-dialog-title" width={400}>
      <header id="sheet-dialog-title">{v.mode === 'add' ? 'New sheet' : 'Sheet size'}</header>
      <div className="content">
        <div className="row">
          <label htmlFor="sd-name">Name</label>
          <input id="sd-name" className="field" spellCheck={false} autoComplete="off" onKeyDown={enter} />
        </div>
        <div className="row">
          <label>Size</label>
          <Stepper min={1} max={256} title="Width" input={{ id: 'sd-w', className: 'mono', inputMode: 'numeric', 'aria-label': 'Width in pixels', onKeyDown: enter }} />
          <span className="times" aria-hidden="true">×</span>
          <Stepper min={1} max={256} title="Height" input={{ id: 'sd-h', className: 'mono', inputMode: 'numeric', 'aria-label': 'Height in pixels', onKeyDown: enter }} />
        </div>
        <div className="row nf-presets" role="group" aria-label="Size presets">
          <label></label>
          {['16', '24', '32', '48', '64'].map((n) => (
            <button key={n} type="button" className="chip" data-sd-size={n} onClick={() => { field('#sd-w').value = n; field('#sd-h').value = n; }}>{n}</button>
          ))}
        </div>
        {v.mode === 'resize' ? <p className="nf-hint">The drawing stays at the bottom centre; pixels outside the new size are cut off. Undo brings them back.</p> : null}
      </div>
      <footer>
        <button type="button" className="btn" data-close="">Cancel</button>
        <button type="button" className="btn primary" id="sd-ok" onClick={() => { finishSheetDialog(); }}>{v.mode === 'add' ? 'Add sheet' : 'Change'}</button>
      </footer>
    </Modal>
  );
}

/* ---------------------------------------------------------------- the list */
export function SheetsSection(): ReactElement | null {
  const v = useStore(sheetsView);
  if (!v.sheets.length) return null;
  const active = v.sheets[v.active];
  return (
    <div id="sheets">
      <div className="sec-head">Sheets<span className="spacer"></span>
        <button className="btn small icon" id="sheet-add" title="New sheet…" onClick={addSheet}><Icon name="plus" /></button>
        <button className="btn small icon" id="sheet-dup" title={`Duplicate “${active?.name ?? 'the sheet'}”`} onClick={() => { tool('duplicate_sheet', {}); }}><Icon name="copy" /></button>
        <button className="btn small icon" id="sheet-del" title={`Delete “${active?.name ?? 'the sheet'}”`} disabled={v.sheets.length < 2}
          onClick={() => { tool('delete_sheet', {}); }}><Icon name="trash" /></button>
        <button className="btn small icon" id="sheet-fit" title="Show all sheets" onClick={fitCanvas}><Icon name="layout-grid" /></button>
      </div>
      <div className="sheet-list">
        {v.sheets.map((s) => {
          const on = s.index === v.active;
          const press = pressableProps(`Sheet ${s.name}, ${s.w} by ${s.h}${on ? ', active' : ''}`);
          return (
            <div key={s.index} className={'sheet' + (on ? ' on' : '')} data-sheet={s.index} aria-current={on ? 'true' : undefined} {...press}
              onClick={() => { if (S.canvas && s.index !== S.canvas.active) tool('set_active', { sheet: s.index }); }}>
              <span className="lic"><Icon name="image" size={14} /></span>
              <SheetName index={s.index} name={s.name} />
              <PeerDots kind="sheet" index={s.index} />
              <button type="button" className="sheet-size mono" title="Change this sheet's size" aria-label={`Size of ${s.name}: ${s.w} by ${s.h}. Change it`}
                onClick={(e) => { e.stopPropagation(); resizeSheet(s.index); }}>{s.w}×{s.h}</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
