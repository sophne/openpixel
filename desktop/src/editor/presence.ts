/* The active tab's live room (host/collab/room.ts) as the editor shows it (drawn by Room.tsx): who else is here (avatars), where their
   pointer is (outlines with name tags over the canvas: 2D here as elements, 3D as line boxes in gl.ts), and
   following someone. This person's own presence goes to the host ten times a second at most, and only when it
   changed; the host passes it on (PC.room brings the others back). Following only moves this view: it never
   writes to the document. */
import { toast } from '../kit/toast';
import { changed, store } from '../lib/store';
import { post } from '../lib/host';
import { S, ui } from '../state/ui';
import { cam, dirty, idx, sliceCell, sliceSize, sv, tool, type Axis } from './core';
import { boxLines, glCanvas, lineBuffer, overlayLines, viewProj } from './gl';
import { setAxis, setMode } from './modes';
import { sliceCanvas, updateSliceLabel } from './slice';

export interface Presence {
  cursor: number[] | null;
  sheet: string | null;
  layer: string | null;
  frame: string | null;
  slice: { axis: Axis; index: number } | null;
  tool: string;
  color: string | null;
  selection: number[] | null;
  view: { mode: '2d'; zoom: number; panX: number; panY: number } | { mode: '3d'; yaw: number; pitch: number; dist: number; tx: number; ty: number; tz: number } | null;
  viewport: [number, number] | null;
  agent: string | null;
}
export interface Peer { peer: number; user: string; name: string; color: string; permission: 'edit' | 'view'; state: Presence | null; seen: number }
export interface RoomViewState {
  status: 'connecting' | 'live' | 'offline' | 'closed' | null;
  permission: 'edit' | 'view' | null;
  you: { peer: number; name: string; color: string } | null;
  peers: Peer[];
  /** The peer this person follows, or null. */
  following: number | null;
}

export const roomView: RoomViewState = store<RoomViewState>({ status: null, permission: null, you: null, peers: [], following: null });

/** A followed person who hasn't moved for this long is let go. */
const IDLE_MS = 60_000;
const EASE_MS = 220;

/** What the host sends (PC.room): the active tab's room, or null when it has none. */
export function applyRoom(v: Omit<RoomViewState, 'following'> | null): void {
  roomView.status = v?.status ?? null;
  roomView.permission = v?.permission ?? null;
  roomView.you = v?.you ?? null;
  roomView.peers = (v?.peers ?? []).slice().sort((a, b) => a.name.localeCompare(b.name) || a.peer - b.peer);
  if (roomView.status !== 'live') lastSent = ''; // after a reconnect the others get this person's presence again
  if (roomView.following !== null && !roomView.peers.some((p) => p.peer === roomView.following)) stopFollowing('They left, so you stopped following.');
  changed(roomView);
  peersMoved();
  if (roomView.following !== null) followTick(false);
}

// MARK: - this person's presence

/** Ids the room uses for layers, frames and sheets: the document's own where it has them, else the position. */
const layerId = (i: number) => String((S.layers[i] as { id?: unknown } | undefined)?.id ?? `l${i}`);
const frameId = (i: number) => String((S.frames[i] as { id?: unknown } | undefined)?.id ?? `f${i}`);
const sheetId = (i: number) => `s${i}`;

function myPresence(): Presence {
  const h = S.hover as { cell?: number[] } | null;
  const flat = S.isSprite || !!S.canvas;
  let cursor: number[] | null = null;
  if (h?.cell) cursor = flat ? [h.cell[0]!, S.sy - 1 - h.cell[1]!] : [h.cell[0]!, h.cell[1]!, h.cell[2]!];
  const active = S.canvas ? S.canvas.active : null;
  const canvasEl = S.mode === '3d' ? glCanvas : sliceCanvas;
  return {
    cursor,
    sheet: active === null ? null : sheetId(active),
    layer: S.layers.length ? layerId(S.layer) : null,
    frame: S.frames.length ? frameId(S.frame) : null,
    slice: S.mode === 'slice' && !flat ? { axis: S.axis, index: S.slice } : null,
    tool: S.tool.slice(0, 32),
    color: S.palette[S.fg] && /^#[0-9a-f]{6}$/i.test(S.palette[S.fg]!) ? S.palette[S.fg]!.toLowerCase() : null,
    selection: null,
    view: S.mode === '3d'
      ? { mode: '3d', yaw: round(cam.yaw), pitch: round(cam.pitch), dist: round(cam.dist), tx: round(cam.tx), ty: round(cam.ty), tz: round(cam.tz) }
      : { mode: '2d', zoom: round(sv.zoom), panX: round(sv.panX), panY: round(sv.panY) },
    viewport: canvasEl ? [Math.round(canvasEl.clientWidth), Math.round(canvasEl.clientHeight)] : null,
    agent: null,
  };
}
const round = (n: number) => Math.round(n * 100) / 100;

let lastSent = '';
let loop: ReturnType<typeof setInterval> | null = null;
/** Starts sending presence (ten times a second at most, only changes). Called once by the editor's init. */
export function startPresence(): void {
  if (loop) return;
  loop = setInterval(() => {
    if (roomView.status !== 'live' || ui.view !== 'editor' || S.home) return;
    const p = myPresence();
    const text = JSON.stringify(p);
    if (text !== lastSent) {
      lastSent = text;
      void post({ kind: 'room', action: 'presence', state: p }).catch(() => undefined);
    }
    if (roomView.following !== null) followTick(false);
  }, 100);
}

// MARK: - the others on the canvas

/** Where on the screen (CSS pixels, inside the canvas) a peer's cursor cell is in this view, or null. */
function cellRect(p: Presence): { x: number; y: number; w: number; h: number } | null {
  const c = p.cursor;
  if (!c) return null;
  if (S.canvas && p.sheet !== sheetId(S.canvas.active)) return null;
  const flat = S.isSprite || !!S.canvas;
  if (S.mode === '3d') return null; // gl.ts draws 3D boxes
  let col: number, row: number;
  if (flat) {
    if (c.length !== 2) return null;
    [col, row] = c as [number, number];
  } else {
    if (c.length !== 3) return null;
    const [x, y, z] = c as [number, number, number];
    const k = S.axis === 'x' ? x : S.axis === 'y' ? y : z;
    if (k !== S.slice) return null;
    if (S.axis === 'z') [col, row] = [x, S.sy - 1 - y];
    else if (S.axis === 'y') [col, row] = [x, z];
    else [col, row] = [z, S.sy - 1 - y];
  }
  return { x: sv.panX + col * sv.zoom, y: sv.panY + row * sv.zoom, w: sv.zoom, h: sv.zoom };
}

/** A peer's selection box on this 2D view (a sprite or this sheet), or null. */
function selectionRect(p: Presence): Rect | null {
  const b = p.selection;
  if (!b || b.length !== 4 || S.mode === '3d' || !(S.isSprite || S.canvas)) return null;
  if (S.canvas && p.sheet !== sheetId(S.canvas.active)) return null;
  const [x0, y0, x1, y1] = b as [number, number, number, number];
  const z = sv.zoom;
  return { x: sv.panX + Math.min(x0, x1) * z, y: sv.panY + Math.min(y0, y1) * z, w: (Math.abs(x1 - x0) + 1) * z, h: (Math.abs(y1 - y0) + 1) * z };
}

/** Projects a point of the 3D view to the canvas (CSS pixels), or null behind the camera. */
function project(x: number, y: number, z: number): { x: number; y: number } | null {
  const m = viewProj();
  const cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
  const cy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
  const cw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  if (cw <= 0) return null;
  return { x: ((cx / cw + 1) / 2) * glCanvas.clientWidth, y: ((1 - cy / cw) / 2) * glCanvas.clientHeight };
}

type Rect = { x: number; y: number; w: number; h: number };
export interface PeerMark { peer: number; name: string; color: string; agent: string | null; box: Rect | null; tag: { x: number; y: number } | null; selection: Rect | null }
/** What the cursors layer draws: one mark per peer whose pointer is in this view. */
export const peerMarks: { list: PeerMark[] } = store({ list: [] });

let rafPending = false;
/** The view or the peers changed: place the marks again (once per frame). */
export function peersMoved(): void {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    placeMarks();
  });
}

/** Called by the frame loop before it draws: when the view moved, the marks move with it in the same frame. */
let lastView = '';
export function viewTick(): void {
  if (!roomView.peers.length && !overlayLines.length) return;
  const v = `${S.mode}|${S.axis}|${S.slice}|${S.canvas?.active}|${sv.zoom}|${sv.panX}|${sv.panY}|${cam.yaw}|${cam.pitch}|${cam.dist}|${cam.tx}|${cam.ty}|${cam.tz}|${glCanvas?.clientWidth}|${glCanvas?.clientHeight}`;
  if (v === lastView) return;
  lastView = v;
  placeMarks();
}

function placeMarks(): void {
  const list: PeerMark[] = [];
  const lines: { color: string; points: number[] }[] = [];
  const flat = S.isSprite || !!S.canvas;
  for (const p of roomView.peers) {
    const st = p.state;
    if (!st) continue;
    if (S.mode === '3d' && !flat && st.cursor?.length === 3) {
      const [x, y, z] = st.cursor as [number, number, number];
      lines.push({ color: p.color, points: boxLines(x, y, z, x + 1, y + 1, z + 1) });
      const at = project(x + 0.5, y + 1.2, z + 0.5);
      list.push({ peer: p.peer, name: p.name, color: p.color, agent: st.agent, box: null, tag: at, selection: null });
      continue;
    }
    const r = cellRect(st);
    list.push({ peer: p.peer, name: p.name, color: p.color, agent: st.agent, box: r, tag: r ? { x: r.x + r.w + 4, y: r.y + r.h + 2 } : null, selection: selectionRect(st) });
  }
  setPeerLines(lines);
  peerMarks.list = list;
  changed(peerMarks);
}

/** The 3D boxes, one line set per colour (gl.ts draws overlayLines). */
function setPeerLines(lines: { color: string; points: number[] }[]): void {
  const byColor = new Map<string, number[]>();
  for (const l of lines) byColor.set(l.color, [...(byColor.get(l.color) ?? []), ...l.points]);
  if (!byColor.size && !overlayLines.length) return;
  for (const o of overlayLines) lineBuffer(o.name, []);
  overlayLines.length = 0;
  for (const [c, pts] of byColor) {
    const name = `peers:${c}`;
    lineBuffer(name, pts);
    overlayLines.push({ name, rgba: [...rgb(c), 0.95] });
  }
  dirty.render3d = true;
}
const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

// MARK: - what the others just changed

export interface Flash { id: number; col: number; row: number; cols: number; rows: number; color: string }
/** Areas of the 2D view others just drew on, shown for a moment. */
export const flashes: { list: Flash[] } = store({ list: [] });
let flashId = 0;

/** What this view showed before an edit from the room arrived, to see what it changed. */
export function beforeRemote(): { comp: Uint8Array; key: string } | null {
  if (roomView.status !== 'live' || S.mode !== 'slice') return null;
  return { comp: S.comp.slice(), key: viewKey() };
}
const viewKey = () => `${S.sx}x${S.sy}x${S.sz}|${S.axis}|${S.slice}|${S.frame}|${S.canvas?.active ?? ''}`;

/** After an edit from the room: a box in the editor's colour around the cells of this view it changed. */
export function flashRemote(before: { comp: Uint8Array; key: string } | null): void {
  if (!before || S.mode !== 'slice' || before.key !== viewKey() || before.comp.length !== S.comp.length) return;
  const { cols, rows } = sliceSize();
  let c0 = Infinity, r0 = Infinity, c1 = -1, r1 = -1;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const [x, y, z] = sliceCell(c, r) as [number, number, number];
    const i = idx(x, y, z);
    if (before.comp[i] === S.comp[i]) continue;
    if (c < c0) c0 = c; if (c > c1) c1 = c; if (r < r0) r0 = r; if (r > r1) r1 = r;
  }
  if (c1 < 0) return;
  const editors = roomView.peers.filter((p) => p.permission === 'edit');
  const color = editors.length === 1 ? editors[0]!.color : '#ffffff';
  const f: Flash = { id: ++flashId, col: c0, row: r0, cols: c1 - c0 + 1, rows: r1 - r0 + 1, color };
  flashes.list = [...flashes.list.slice(-7), f];
  changed(flashes);
  setTimeout(() => {
    flashes.list = flashes.list.filter((x) => x !== f);
    changed(flashes);
  }, 900);
}

// MARK: - following

/** What following last set, to tell the person's own moves from ours. */
let applied: { zoom: number; panX: number; panY: number; yaw: number; pitch: number; dist: number; sheet: number | null; frame: number } | null = null;
let easing = 0;

export function follow(peer: number): void {
  if (roomView.following === peer) { stopFollowing(); return; }
  roomView.following = peer;
  applied = null;
  changed(roomView);
  followTick(true);
}

export function stopFollowing(note?: string): void {
  if (roomView.following === null) return;
  if (note) toast(note);
  roomView.following = null;
  applied = null;
  cancelAnimationFrame(easing);
  changed(roomView);
}

/** The person this one follows, while following. */
export const followed = (): Peer | null => roomView.peers.find((p) => p.peer === roomView.following) ?? null;

function movedByMe(): boolean {
  if (!applied || easing) return false;
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
  if (S.canvas && applied.sheet !== null && S.canvas.active !== applied.sheet) return true;
  if (S.frame !== applied.frame) return true;
  if (S.mode === '3d') return !near(cam.yaw, applied.yaw) || !near(cam.pitch, applied.pitch) || !near(cam.dist, applied.dist);
  return !near(sv.zoom, applied.zoom) || !near(sv.panX, applied.panX) || !near(sv.panY, applied.panY);
}

/** Brings this view to the followed person's: their sheet, frame and slice, and their view eased in, fitted to
    this window. Stops when this person moves the view themselves, or the other has been idle for a minute. */
function followTick(force: boolean): void {
  const p = followed();
  if (!p) return stopFollowing();
  if (Date.now() - p.seen > IDLE_MS) return stopFollowing(`${p.name} has been idle for a minute, so you stopped following.`);
  if (!force && movedByMe()) return stopFollowing();
  const st = p.state;
  if (!st?.view) return;
  // Their sheet first (the editor's own choice of what to show: nothing in the document changes). Switching sheets
  // moves this view to the new sheet's corner, so the easing waits until the switch has landed.
  const sheet = st.sheet && S.canvas ? Number(st.sheet.slice(1)) : null;
  if (sheet !== null && S.canvas && Number.isInteger(sheet) && sheet !== S.canvas.active && sheet < S.canvas.sheets.length) {
    applied = null;
    lastFollowed = '';
    if (Date.now() - sheetAskedAt > 1000) { sheetAskedAt = Date.now(); void tool('set_active', { sheet }); }
    return;
  }
  const want = JSON.stringify([st.view, st.sheet, st.frame, st.slice, st.viewport]);
  if (!force && want === lastFollowed) return;
  lastFollowed = want;
  const frame = st.frame ? S.frames.findIndex((_f, i) => frameId(i) === st.frame) : -1;
  if (frame >= 0 && frame !== S.frame) void tool('set_active', { frame });
  const v = st.view;
  if (v.mode === '3d') {
    if (S.mode !== '3d') setMode('3d');
    ease({ yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, tx: cam.tx, ty: cam.ty, tz: cam.tz }, { yaw: v.yaw, pitch: v.pitch, dist: v.dist, tx: v.tx, ty: v.ty, tz: v.tz }, (o) => {
      Object.assign(cam, o);
      dirty.render3d = true;
    }, sheet, frame);
    return;
  }
  if (S.mode !== 'slice') setMode('slice');
  if (st.slice && !S.isSprite && !S.canvas) {
    if (S.axis !== st.slice.axis) setAxis(st.slice.axis);
    if (S.slice !== st.slice.index) { S.slice = st.slice.index; updateSliceLabel(); }
  }
  // Their view centre stays the centre here; their zoom scales by how much more (or less) room this window has.
  const [tw, th] = st.viewport ?? [sliceCanvas.clientWidth, sliceCanvas.clientHeight];
  const mw = sliceCanvas.clientWidth || tw, mh = sliceCanvas.clientHeight || th;
  const cx = (tw / 2 - v.panX) / v.zoom, cy = (th / 2 - v.panY) / v.zoom;
  const zoom = Math.max(0.25, Math.min(256, v.zoom * Math.min(mw / Math.max(1, tw), mh / Math.max(1, th))));
  ease({ zoom: sv.zoom, panX: sv.panX, panY: sv.panY }, { zoom, panX: mw / 2 - cx * zoom, panY: mh / 2 - cy * zoom }, (o) => {
    Object.assign(sv, o);
    dirty.slice = true;
    updateSliceLabel();
  }, sheet, frame);
}
let lastFollowed = '';
let sheetAskedAt = 0;

function ease<T extends Record<string, number>>(from: T, to: T, set: (o: T) => void, sheet: number | null, frame: number): void {
  cancelAnimationFrame(easing);
  const t0 = performance.now();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const done = () => {
    easing = 0;
    applied = { zoom: sv.zoom, panX: sv.panX, panY: sv.panY, yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, sheet: sheet ?? (S.canvas ? S.canvas.active : null), frame: frame >= 0 ? frame : S.frame };
    peersMoved();
  };
  if (reduce) { set(to); done(); return; }
  const step = (now: number) => {
    const t = Math.min(1, (now - t0) / EASE_MS), k = 1 - Math.pow(1 - t, 3);
    const o = {} as Record<string, number>;
    for (const key of Object.keys(to)) o[key] = from[key]! + (to[key]! - from[key]!) * k;
    set(o as T);
    peersMoved();
    if (t < 1) easing = requestAnimationFrame(step);
    else done();
  };
  easing = requestAnimationFrame(step);
}

// Esc stops following (the kit's own Escape handling goes on as usual).
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && roomView.following !== null) stopFollowing();
  });
}

/** Initials for an avatar. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? `${parts[0]![0]}${parts[parts.length - 1]![0]}` : (parts[0] ?? '?').slice(0, 2);
  return s.toUpperCase();
}

/** What a peer is doing, for the avatar's hover card. */
export function doing(p: Peer): string {
  const st = p.state;
  if (!st) return 'Just arrived';
  if (st.agent) return `${st.agent} is drawing for them`;
  const where = st.sheet && S.canvas ? S.canvas.sheets[Number(st.sheet.slice(1))]?.name : null;
  const layer = st.layer ? S.layers.find((_l, i) => layerId(i) === st.layer)?.name : null;
  const bits = [st.tool ? `Using ${st.tool}` : 'Looking', layer ? `on ${layer}` : null, where ? `in ${where}` : null, p.permission === 'view' ? '(can view)' : null];
  return bits.filter(Boolean).join(' ');
}

/** Which peers are on a layer, frame or sheet (the dots in those lists). */
export function peersOn(kind: 'layer' | 'frame' | 'sheet', index: number): Peer[] {
  const id = kind === 'layer' ? layerId(index) : kind === 'frame' ? frameId(index) : sheetId(index);
  return roomView.peers.filter((p) => p.state && p.state[kind] === id);
}
