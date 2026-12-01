"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** Draws an image into a canvas at its own size, once the canvas is in the page; CSS sets the size it is shown at. */
function useCanvas(image: ImageData | null, ready: boolean) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !image) return;
    c.width = image.width;
    c.height = image.height;
    c.getContext("2d")!.putImageData(image, 0, 0);
  }, [image, ready]);
  return ref;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * The picture and its pixel art in one frame, split by a handle you drag (or move with the arrow keys): the
 * original on the left, the pixel art on the right. The pixel art is shown at the largest whole-number zoom that
 * fits, so every art pixel is the same size on screen.
 */
export default function BeforeAfter({
  before,
  after,
  tags = ["Before", "Pixel art"],
  label = "Compare the picture and the pixel art",
  children,
}: {
  before: ImageData;
  after: ImageData | null;
  /** The names on the left and right halves. */
  tags?: [string, string];
  /** What the handle compares, for screen readers. */
  label?: string;
  /** Shown at the right of the bar under the picture. */
  children?: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [pos, setPos] = useState(0.5);
  const dragging = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setRoom({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shown = after ?? before;
  const fit = room.w && room.h ? Math.min(room.w / shown.width, room.h / shown.height) : 0;
  const zoom = after && fit >= 1 ? Math.floor(fit) : fit;
  const w = Math.round(shown.width * zoom);
  const h = Math.round(shown.height * zoom);
  const split = after ? pos : 1;
  const beforeRef = useCanvas(before, w > 0);
  const afterRef = useCanvas(after, w > 0);

  const moveTo = (clientX: number) => {
    const r = frame.current?.getBoundingClientRect();
    if (r && r.width) setPos(clamp((clientX - r.left) / r.width));
  };

  return (
    <div className="px-compare">
      <div className="px-view" ref={box}>
        {w > 0 ? (
          <div
            ref={frame}
            className={`px-frame${after ? " split" : ""}`}
            style={{ width: w, height: h }}
            onPointerDown={(e) => {
              // One finger drives the handle: a second touch is ignored until the first lifts.
              if (!after || dragging.current !== null) return;
              dragging.current = e.pointerId;
              e.currentTarget.setPointerCapture(e.pointerId);
              moveTo(e.clientX);
            }}
            onPointerMove={(e) => {
              if (dragging.current === e.pointerId) moveTo(e.clientX);
            }}
            onPointerUp={(e) => {
              if (dragging.current === e.pointerId) dragging.current = null;
            }}
            onPointerCancel={() => (dragging.current = null)}
          >
            <canvas ref={afterRef} className="px-layer pixel" aria-hidden="true" hidden={!after} />
            <canvas
              ref={beforeRef}
              className="px-layer"
              aria-hidden="true"
              style={{ clipPath: `inset(0 ${(1 - split) * 100}% 0 0)` }}
            />
            {after ? (
              <>
                <span className="px-tag before" data-hidden={pos < 0.18 || undefined}>
                  {tags[0]}
                </span>
                <span className="px-tag after" data-hidden={pos > 0.82 || undefined}>
                  {tags[1]}
                </span>
                <div
                  className="px-handle"
                  style={{ left: `${pos * 100}%` }}
                  role="slider"
                  tabIndex={0}
                  aria-label={label}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(pos * 100)}
                  aria-valuetext={`${Math.round(pos * 100)}% original`}
                  onKeyDown={(e) => {
                    const step = e.shiftKey ? 0.25 : 0.05;
                    const next =
                      e.key === "ArrowLeft" || e.key === "ArrowDown"
                        ? pos - step
                        : e.key === "ArrowRight" || e.key === "ArrowUp"
                          ? pos + step
                          : e.key === "Home"
                            ? 0
                            : e.key === "End"
                              ? 1
                              : null;
                    if (next === null) return;
                    e.preventDefault();
                    setPos(clamp(next));
                  }}
                >
                  <span aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 16 16">
                      <path d="M6 4L2 8l4 4M10 4l4 4-4 4" />
                    </svg>
                  </span>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="px-bar">
        <p className="px-caption">
          {after ? `${after.width} × ${after.height} px${zoom >= 2 ? ` · shown at ${zoom}×` : ""}` : "Working…"}
        </p>
        {children}
      </div>
    </div>
  );
}
