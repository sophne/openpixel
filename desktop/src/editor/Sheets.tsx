/* A canvas file's sheets, above the layers: click one to work on it, double-click its name to rename it. Add,
   duplicate and delete act on the active sheet; the last button shows every sheet at once. Shown only for a canvas. */
import type { ReactElement } from 'react';
import { askName, pressableProps } from '../kit';
import { Icon } from '../lib/icons';
import { useStore } from '../lib/store';
import { S } from '../state/ui';
import { sheetsView, tool } from './core';
import { fitCanvas } from './slice';

async function renameSheet(index: number, name: string): Promise<void> {
  const to = await askName('Rename sheet', 'Rename', name, 'Sheet name');
  if (to && to.trim() && to.trim() !== name) tool('set_sheet', { sheet: index, name: to.trim() });
}

export function SheetsSection(): ReactElement | null {
  const v = useStore(sheetsView);
  if (!v.sheets.length) return null;
  const active = v.sheets[v.active];
  return (
    <div id="sheets">
      <div className="sec-head">Sheets<span className="spacer"></span>
        <button className="btn small icon" id="sheet-add" title="New sheet" onClick={() => { tool('add_sheet', {}); }}><Icon name="plus" /></button>
        <button className="btn small icon" id="sheet-dup" title={`Duplicate “${active?.name ?? 'the sheet'}”`} onClick={() => { tool('duplicate_sheet', {}); }}><Icon name="copy" /></button>
        <button className="btn small icon" id="sheet-del" title={`Delete “${active?.name ?? 'the sheet'}”`} disabled={v.sheets.length < 2}
          onClick={() => { tool('delete_sheet', {}); }}><Icon name="trash" /></button>
        <button className="btn small icon" id="sheet-fit" title="Show all sheets" onClick={fitCanvas}><Icon name="layout-grid" /></button>
      </div>
      <div className="sheet-list" key={v.n}>
        {v.sheets.map((s) => {
          const on = s.index === v.active;
          const press = pressableProps(`Sheet ${s.name}, ${s.w} by ${s.h}${on ? ', active' : ''}`);
          return (
            <div key={s.index} className={'sheet' + (on ? ' on' : '')} data-sheet={s.index} aria-current={on ? 'true' : undefined} {...press}
              onClick={() => { if (S.canvas && s.index !== S.canvas.active) tool('set_active', { sheet: s.index }); }}>
              <span className="lic"><Icon name="image" size={14} /></span>
              <span className="lname" title="Double-click to rename" onDoubleClick={(e) => { e.stopPropagation(); renameSheet(s.index, s.name); }}>{s.name}</span>
              <span className="sheet-size mono">{s.w}×{s.h}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
