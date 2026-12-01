"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cellSize, type Frame } from "@/lib/tools/sheet";

type Cell = { x: number; y: number; w: number; h: number };
export type Room = { w: number; h: number };

/** Whole-number zoom when it fits at 1× or more, so every pixel is the same size; smaller otherwise. */
export const zoomFor = (w: number, h: number, roomW: number, roomH: number) => {
  if (roomW <= 0 || roomH <= 0) return 0;
  const fit = Math.min(roomW / w, roomH / h);
  return fit >= 1 ? Math.floor(fit) : fit;
};

/**
 * Plays frames with their own delays, as large as fits `box` at a whole-number zoom, and reports which one is
 * showing (`onFrame` should be stable, like a setState).
 */
export function Player({ frames, box, onFrame }: { frames: Frame[]; box: Room; onFrame: (i: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [w, h] = cellSize(frames);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d")!;
    let i = 0;
    let timer = 0;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = () => {
      const k = i % frames.length;
      const f = frames[k];
      ctx.clearRect(0, 0, w, h);
      ctx.putImageData(f.image, Math.floor((w - f.image.width) / 2), Math.floor((h - f.image.height) / 2));
      onFrame(k);
      i++;
      if (!still && frames.length > 1) timer = window.setTimeout(draw, Math.max(20, f.delay));
    };
    draw();
    return () => window.clearTimeout(timer);
  }, [frames, w, h, onFrame]);
  const z = zoomFor(w, h, box.w, box.h) || 1;
  return (
    <canvas
      ref={ref}
      className="pixel"
      role="img"
      aria-label="The animation playing"
      style={{ width: Math.round(w * z), height: Math.round(h * z) }}
    />
  );
}

/**
 * The sprite sheet, as large as fits and centred, like the converter's picture: cells outlined on top (lines, never
 * painted into the pixels) and the cell of the frame that's playing lit up. Reports the room it has, so the sheet's
 * columns can be picked to fill it.
 */
export default function SheetStage({
  sheet,
  cells,
  lit,
  cuts = false,
  caption,
  onRoom,
  children,
}: {
  sheet: ImageData;
  /** Every cell of the grid. */
  cells: Cell[];
  /** The cell of the frame that's playing. */
  lit?: Cell;
  /** Outline the cells strongly (cutting a sheet) rather than faintly (a sheet just made). */
  cuts?: boolean;
  caption: string;
  /** Called with the room the sheet may fill whenever it changes (should be stable, like a setState). */
  onRoom?: (room: Room) => void;
  /** Shown at the right of the bar under the sheet. */
  children?: ReactNode;
}) {
  const view = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room>({ w: 0, h: 0 });
  const canvas = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setRoom({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (room.w && room.h) onRoom?.(room);
  }, [room, onRoom]);

  const zoom = zoomFor(sheet.width, sheet.height, room.w, room.h);
  const w = Math.round(sheet.width * zoom);
  const h = Math.round(sheet.height * zoom);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    c.width = sheet.width;
    c.height = sheet.height;
    c.getContext("2d")!.putImageData(sheet, 0, 0);
  }, [sheet, w]);

  return (
    <div className="ss-stage">
      <div className="ss-view" ref={view}>
        {w > 0 ? (
          <div className="ss-layout">
            <div className="ss-sheet" style={{ width: w, height: h }}>
              <canvas ref={canvas} className="pixel" aria-label="The sprite sheet" role="img" />
              <svg
                className={`ss-cells${cuts ? " cuts" : ""}`}
                viewBox={`0 0 ${sheet.width} ${sheet.height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {lit ? <rect className="lit" x={lit.x} y={lit.y} width={lit.w} height={lit.h} /> : null}
                {cells.map((c, i) => (
                  <rect
                    key={i}
                    x={c.x + 0.5 / zoom}
                    y={c.y + 0.5 / zoom}
                    width={c.w - 1 / zoom}
                    height={c.h - 1 / zoom}
                  />
                ))}
              </svg>
            </div>
          </div>
        ) : null}
      </div>
      <div className="px-bar">
        <p className="px-caption">
          {caption}
          {zoom >= 2 ? ` · shown at ${zoom}×` : ""}
        </p>
        {children}
      </div>
    </div>
  );
}
