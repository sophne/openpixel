"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import Sprite from "@/components/Sprite";
import SheetStage, { Player, type Room } from "@/components/tools/SheetStage";
import { OpenInOpenPixel, SaveButton, Seg, useImageFiles, type FileSource } from "@/components/tools/ToolBits";
import { trackEvent } from "@/lib/consent";
import { featureArt } from "@/lib/feature-art";
import { zip } from "@/lib/pixel-icon-render";
import { decodeGif, encodeGif, isGif } from "@/lib/tools/gif";
import { baseName, imagesToOpenPixel, openPixelProblem } from "@/lib/tools/openpixel";
import { blobBytes, blockScale, decodeImage, pngBlob, shrink } from "@/lib/tools/raster";
import {
  asepriteJson,
  cellSize,
  cutFrames,
  godotSpriteFrames,
  guessSlice,
  packSheet,
  sliceCells,
  type Cell,
  type Frame,
  type Slice,
} from "@/lib/tools/sheet";

const TOOL = "sprite-sheet";
type Mode = "make" | "split";

/**
 * This tool's own PostHog events, so it stands apart from the other tools:
 * - sprite_sheet_upload: files were added (or failed to read), and which way they went. Never a file name.
 * - sprite_sheet_download: a sheet, GIF, frames, data file or .openpixel file was saved, with what made it.
 * Every value is a string, like the site's other events.
 */
const EVENT = { upload: "sprite_sheet_upload", download: "sprite_sheet_download" };

/** Natural order for file names, so frame2 comes before frame10. */
const byName = (a: File, b: File) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

const EXAMPLES: Record<Mode, { url: string; name: string; type: string }> = {
  make: { url: "/explore/char-knight.gif", name: "knight.gif", type: "image/gif" },
  split: { url: "/explore/char-knight.png", name: "knight-sheet.png", type: "image/png" },
};

/** Frames centred in cells as big as the largest, for the .openpixel file. */
function evenFrames(list: Frame[]): ImageData[] {
  const [w, h] = cellSize(list);
  return list.map((f) => {
    const img = new ImageData(w, h);
    const src = new Uint32Array(f.image.data.buffer);
    const dst = new Uint32Array(img.data.buffer);
    const ox = Math.floor((w - f.image.width) / 2);
    const oy = Math.floor((h - f.image.height) / 2);
    for (let y = 0; y < f.image.height; y++)
      for (let x = 0; x < f.image.width; x++) dst[(y + oy) * w + x + ox] = src[y * f.image.width + x];
    return img;
  });
}

/**
 * The number of columns that shows the frames biggest in the stage's room; among equals, the one with fewest empty
 * cells. Before the room is known, rows of up to 8.
 */
function bestColumns(n: number, cw: number, ch: number, room: Room) {
  if (!room.w || !room.h || !cw || !ch) return Math.min(n, 8);
  let best = 1;
  let bestFit = -1;
  let bestEmpty = Infinity;
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c);
    const fit = Math.min(room.w / (c * cw), room.h / (rows * ch));
    const empty = c * rows - n;
    if (fit > bestFit * 1.0001 || (fit >= bestFit * 0.9999 && empty < bestEmpty)) {
      best = c;
      bestFit = fit;
      bestEmpty = empty;
    }
  }
  return best;
}

async function framesZip(list: Frame[], name: string) {
  const pad = String(list.length - 1).length;
  const entries = await Promise.all(
    list.map(async (f, i) => ({
      path: `${name}/${name}-${String(i).padStart(pad, "0")}.png`,
      data: await blobBytes(await pngBlob(f.image)),
    })),
  );
  return zip(entries);
}

export default function SpriteSheetTool() {
  const [mode, setMode] = useState<Mode>("make");
  const [error, setError] = useState<string | null>(null);

  // GIF or frames → sheet
  const [frames, setFrames] = useState<Frame[]>([]);
  const [fromGif, setFromGif] = useState(false);
  const [makeName, setMakeName] = useState("sprite");
  // Columns are picked to fill the stage until they are set by hand.
  const [columns, setColumns] = useState<number | null>(null);
  const [pngFps, setPngFps] = useState(10);
  const [room, setRoom] = useState<Room>({ w: 0, h: 0 });
  const [active, setActive] = useState(0);

  // Sheet → GIF or frames
  const [sheet, setSheet] = useState<ImageData | null>(null);
  const [splitName, setSplitName] = useState("sheet");
  const [slice, setSlice] = useState<Slice>({ w: 32, h: 32, ox: 0, oy: 0, gap: 0 });
  const [fps, setFps] = useState(10);

  const startFrames = (list: Frame[], gif: boolean, name: string) => {
    setFrames(list);
    setFromGif(gif);
    setColumns(null);
    setMakeName(baseName(name, "sprite"));
    setMode("make");
  };

  const startSheet = (img: ImageData, name: string) => {
    setSheet(img);
    setSlice(guessSlice(img));
    setSplitName(baseName(name, "sheet"));
    setMode("split");
  };

  /** One animated GIF or several frames make a sheet; one still picture is a sheet to cut. */
  const take = async (files: File[], source: FileSource | "example") => {
    setError(null);
    const first = files[0];
    const base = { source, file_type: first.type || "unknown", files: String(files.length) };
    try {
      const bytes = await blobBytes(first);
      if (files.length === 1 && isGif(bytes) && decodeGif(bytes).length > 1) {
        const gif = decodeGif(bytes);
        startFrames(
          gif.map((f) => ({ image: f.image, delay: f.delay })),
          true,
          first.name,
        );
        const [w, h] = cellSize(gif);
        trackEvent(EVENT.upload, {
          ...base,
          result: "ok",
          mode: "make",
          frames: String(gif.length),
          width: String(w),
          height: String(h),
          enlarged: String(blockScale(gif.map((f) => f.image))),
        });
      } else if (files.length === 1) {
        const img = await decodeImage(first);
        startSheet(img, first.name);
        trackEvent(EVENT.upload, {
          ...base,
          result: "ok",
          mode: "split",
          width: String(img.width),
          height: String(img.height),
        });
      } else {
        const images = await Promise.all([...files].sort(byName).map((f) => decodeImage(f)));
        startFrames(
          images.map((image) => ({ image, delay: 1000 / pngFps })),
          false,
          first.name,
        );
        const [w, h] = cellSize(images.map((image) => ({ image, delay: 0 })));
        trackEvent(EVENT.upload, {
          ...base,
          result: "ok",
          mode: "make",
          frames: String(images.length),
          width: String(w),
          height: String(h),
          enlarged: String(blockScale(images)),
        });
      }
    } catch {
      setError("Those files couldn't be read. Use an animated GIF, PNG frames or a PNG sprite sheet.");
      trackEvent(EVENT.upload, { ...base, result: "unreadable" });
    }
  };

  const files = useImageFiles({ accept: "image/png,image/gif,image/webp", multiple: true, onFiles: take });

  // Frames from PNGs play at the chosen speed; a GIF keeps its own delays.
  // GIFs are often exported enlarged (8×, 16×): found here, and always shrunk back to true pixels.
  const enlarged = useMemo(() => (frames.length ? blockScale(frames.map((f) => f.image)) : 1), [frames]);
  const timed = useMemo(
    () =>
      frames.map((f) => ({
        image: shrink(f.image, enlarged),
        delay: fromGif ? f.delay : 1000 / pngFps,
      })),
    [frames, fromGif, pngFps, enlarged],
  );
  const [tw, th] = timed.length ? cellSize(timed) : [0, 0];
  const cols = Math.max(1, Math.min(columns ?? bestColumns(timed.length, tw, th, room), timed.length || 1));
  const packed = useMemo(() => (timed.length ? packSheet(timed, cols, 0) : null), [timed, cols]);

  const cells = useMemo(() => (sheet ? sliceCells(sheet.width, sheet.height, slice) : []), [sheet, slice]);
  const cut = useMemo(() => (sheet ? cutFrames(sheet, cells, 1000 / fps, true) : []), [sheet, cells, fps]);
  // The cells that hold frames (empty ones skipped the same way as the frames), for the data files and the stage.
  const kept = useMemo(() => {
    if (!sheet) return cells;
    return cells.filter((c) => {
      for (let y = c.y; y < c.y + c.h; y++)
        for (let x = c.x; x < c.x + c.w; x++) if (sheet.data[(y * sheet.width + x) * 4 + 3]) return true;
      return false;
    });
  }, [sheet, cells]);

  // What the panel's downloads work from, whichever way round.
  const out: { name: string; sheet: ImageData; list: Frame[]; cells: Cell[] } | null =
    mode === "make"
      ? packed && { name: makeName, sheet: packed.sheet, list: timed, cells: packed.cells }
      : sheet && cut.length
        ? { name: splitName, sheet, list: cut, cells: kept }
        : null;
  const ready = Boolean(out);
  const loadedAnything = frames.length > 0 || Boolean(sheet);
  const [cw, ch] = out ? cellSize(out.list) : [0, 0];

  const tracked = (format: string) => () =>
    out &&
    trackEvent(EVENT.download, {
      format,
      mode,
      frames: String(out.list.length),
      cell: `${cw}x${ch}`,
      sheet: `${out.sheet.width}x${out.sheet.height}`,
      timing: mode === "make" && fromGif ? "gif" : `${mode === "make" ? pngFps : fps}fps`,
    });

  const colCount = sheet ? Math.max(1, Math.round((sheet.width - slice.ox + slice.gap) / (slice.w + slice.gap))) : 1;
  const rowCount = sheet ? Math.max(1, Math.round((sheet.height - slice.oy + slice.gap) / (slice.h + slice.gap))) : 1;
  const delays = fromGif ? [...new Set(frames.map((f) => f.delay))].sort((a, b) => a - b) : [];
  // What was found in the file, under the animation, like the converter's pixel grid line.
  const found = !out
    ? null
    : mode === "split"
      ? `Cut into ${colCount} × ${rowCount} frames of ${slice.w} × ${slice.h} px, empty ones skipped.`
      : fromGif
        ? `${frames.length} frames from the GIF, ${delays.length > 2 ? `${delays[0]}–${delays.at(-1)}` : delays.join(" and ")} ms each.`
        : `${frames.length} frames, in file-name order.`;

  const empty =
    mode === "make"
      ? { title: "Drop an animated GIF or PNG frames", hint: "Frames are sorted by file name." }
      : { title: "Drop a sprite sheet", hint: "A PNG with the frames in a grid or a strip." };

  return (
    <div className={`px-studio ss-studio${ready ? "" : " empty"}`}>
      <div className={`px-stage${files.over ? " over" : ""}`} {...files.dropProps}>
        {files.input}
        {out ? (
          <SheetStage
            sheet={out.sheet}
            cells={mode === "make" ? out.cells : cells}
            lit={out.cells[active]}
            cuts={mode === "split"}
            onRoom={setRoom}
            caption={
              mode === "make"
                ? `${out.list.length} frames of ${cw} × ${ch} px · sheet ${out.sheet.width} × ${out.sheet.height} px`
                : `${out.list.length} frames of ${cw} × ${ch} px`
            }
          >
            <button type="button" className="button small" onClick={files.open}>
              New file
            </button>
          </SheetStage>
        ) : (
          <div className="px-empty">
            <Sprite art={featureArt.sheets} scale={4} label="" />
            <h2>{loadedAnything ? empty.title : "Drop a GIF, frames or a sprite sheet"}</h2>
            <p>
              {loadedAnything
                ? empty.hint
                : "A GIF or frames become a sheet; a sheet is cut into a GIF. Nothing is uploaded."}
            </p>
            <div className="row-buttons center">
              <button type="button" className="button primary large" onClick={files.open}>
                Choose files
              </button>
              <button
                type="button"
                className="button large"
                onClick={async () => {
                  const ex = EXAMPLES[mode];
                  const blob = await (await fetch(ex.url)).blob();
                  await take([new File([blob], ex.name, { type: ex.type })], "example");
                }}
              >
                Try an example
              </button>
            </div>
          </div>
        )}
        {error ? <p className="tool-error px-error">{error}</p> : null}
      </div>

      <aside className="px-panel" aria-label="Settings">
        <div className="px-settings">
          <div className="px-group">
            <Seg<Mode>
              label="Which way"
              value={mode}
              onChange={(m) => {
                setMode(m);
                setError(null);
              }}
              options={[
                { id: "make", label: "GIF → sheet" },
                { id: "split", label: "Sheet → GIF" },
              ]}
            />
          </div>

          <div className="px-group">
            <figure className="ss-anim" aria-label="The animation">
              {out ? <Player frames={out.list} box={{ w: 228, h: 160 }} onFrame={setActive} /> : null}
            </figure>
            {found ? <p className="px-hint">{found}</p> : null}
            {/* Speed sits under the animation it changes; a GIF's frames keep their own timing. */}
            {mode === "split" ? (
              <Range label="Speed" value={`${fps} fps`} min={1} max={30} current={fps} onChange={setFps} />
            ) : !fromGif && frames.length ? (
              <Range label="Speed" value={`${pngFps} fps`} min={1} max={30} current={pngFps} onChange={setPngFps} />
            ) : null}
          </div>

          {mode === "make" ? (
            <div className="px-group ss-settings" inert={!ready}>
              <Range
                label="Columns"
                value={`${cols} × ${Math.ceil(frames.length / cols) || 1}`}
                min={1}
                max={Math.max(1, frames.length)}
                current={cols}
                onChange={setColumns}
                extra={
                  columns === null ? (
                    <span className="px-value">Auto</span>
                  ) : (
                    <button type="button" className="tool-link" onClick={() => setColumns(null)}>
                      Auto
                    </button>
                  )
                }
              />
            </div>
          ) : null}
        </div>

        <div className="px-actions" inert={!ready}>
          {mode === "make" ? (
            <SaveButton
              tool={TOOL}
              format="sheet-png"
              label="Download sprite sheet"
              className="button primary"
              file={`${out?.name ?? "sprite"}.png`}
              make={() => (out ? pngBlob(out.sheet) : "")}
              onSaved={tracked("sheet-png")}
            />
          ) : (
            <SaveButton
              tool={TOOL}
              format="gif"
              label="Download GIF"
              className="button primary"
              file={`${out?.name ?? "sheet"}.gif`}
              make={() => (out ? new Blob([encodeGif(out.list)], { type: "image/gif" }) : "")}
              onSaved={tracked("gif")}
            />
          )}
          <OpenInOpenPixel
            compact
            tool={TOOL}
            file={out?.name ?? "sprite"}
            problem={out ? openPixelProblem(cw, ch, out.list.length) : null}
            make={() =>
              out
                ? imagesToOpenPixel(
                    out.name,
                    evenFrames(out.list),
                    out.list.map((f) => f.delay),
                  )
                : ""
            }
            onSaved={tracked("openpixel")}
          />
          <p className="ss-more">
            {mode === "make" && !fromGif ? (
              <SaveButton
                tool={TOOL}
                format="gif"
                label="GIF"
                className="tool-link"
                file={`${out?.name ?? "sprite"}.gif`}
                make={() => (out ? new Blob([encodeGif(out.list)], { type: "image/gif" }) : "")}
                onSaved={tracked("gif")}
              />
            ) : null}
            <SaveButton
              tool={TOOL}
              format="frames-zip"
              label="Frames (.zip)"
              className="tool-link"
              file={`${out?.name ?? "sprite"}-frames.zip`}
              make={() => (out ? framesZip(out.list, out.name) : "")}
              onSaved={tracked("frames-zip")}
            />
            <SaveButton
              tool={TOOL}
              format="json"
              label="Phaser .json"
              className="tool-link"
              file={`${out?.name ?? "sprite"}.json`}
              type="application/json"
              make={() =>
                out
                  ? asepriteJson(
                      `${out.name}.png`,
                      out.sheet.width,
                      out.sheet.height,
                      out.cells,
                      out.list.map((f) => f.delay),
                      out.name,
                    )
                  : ""
              }
              onSaved={tracked("json")}
            />
            <SaveButton
              tool={TOOL}
              format="godot"
              label="Godot .tres"
              className="tool-link"
              file={`${out?.name ?? "sprite"}.tres`}
              type="text/plain"
              make={() =>
                out
                  ? godotSpriteFrames(
                      `${out.name}.png`,
                      out.cells,
                      out.list.map((f) => f.delay),
                      out.name,
                    )
                  : ""
              }
              onSaved={tracked("godot")}
            />
          </p>
        </div>
      </aside>
    </div>
  );
}

/** A slider with its label on the left and its value on the right. */
function Range({
  label,
  value,
  min,
  max,
  current,
  onChange,
  extra,
}: {
  label: string;
  value: string;
  min: number;
  max: number;
  current: number;
  onChange: (v: number) => void;
  /** Shown before the value, like an "Auto" switch. */
  extra?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="px-range">
      <span className="px-row">
        <label className="px-label" htmlFor={id}>
          {label}
        </label>
        <span className="px-inline">
          {extra}
          <span className="px-value">{value}</span>
        </span>
      </span>
      <input id={id} type="range" min={min} max={max} value={current} onChange={(e) => onChange(+e.target.value)} />
    </div>
  );
}
