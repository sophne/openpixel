"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Dropzone, Field, OpenInOpenPixel, Preview, SaveButton, Seg } from "@/components/tools/ToolBits";
import { trackEvent } from "@/lib/consent";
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
  type Frame,
  type Slice,
} from "@/lib/tools/sheet";

const TOOL = "sprite-sheet";
type Tab = "make" | "split";

/** Plays frames with their own delays, at the largest whole-number zoom that fits. */
function Player({ frames, max = 300 }: { frames: Frame[]; max?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [w, h] = frames.length ? cellSize(frames) : [1, 1];
  const zoom = Math.max(1, Math.floor(max / Math.max(w, h)));
  const fit = Math.max(w, h) > max ? max / Math.max(w, h) : zoom;
  useEffect(() => {
    const c = ref.current;
    if (!c || !frames.length) return;
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d")!;
    let i = 0;
    let timer = 0;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = () => {
      const f = frames[i % frames.length];
      ctx.clearRect(0, 0, w, h);
      ctx.putImageData(f.image, Math.floor((w - f.image.width) / 2), Math.floor((h - f.image.height) / 2));
      i++;
      if (!still && frames.length > 1) timer = window.setTimeout(draw, Math.max(20, f.delay));
    };
    draw();
    return () => window.clearTimeout(timer);
  }, [frames, w, h]);
  return (
    <figure className="tool-preview">
      <div className="tool-checker">
        <canvas ref={ref} className="pixel" role="img" aria-label="The animation playing" style={{ width: Math.round(w * fit), height: Math.round(h * fit) }} />
      </div>
      <figcaption>
        {frames.length} frame{frames.length === 1 ? "" : "s"} · {w} × {h} px
      </figcaption>
    </figure>
  );
}

/** Natural order for file names, so frame2 comes before frame10. */
const byName = (a: File, b: File) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

export default function SpriteSheetTool() {
  const [tab, setTab] = useState<Tab>("make");
  const [error, setError] = useState<string | null>(null);

  // Make a sheet
  const [frames, setFrames] = useState<Frame[]>([]);
  const [fromGif, setFromGif] = useState(false);
  const [makeName, setMakeName] = useState("sprite");
  const [columns, setColumns] = useState(8);
  const [padding, setPadding] = useState(0);
  const [pngFps, setPngFps] = useState(10);
  const [shrinkOn, setShrinkOn] = useState(true);

  // Split a sheet
  const [sheet, setSheet] = useState<ImageData | null>(null);
  const [splitName, setSplitName] = useState("sheet");
  const [slice, setSlice] = useState<Slice>({ w: 32, h: 32, ox: 0, oy: 0, gap: 0 });
  const [fps, setFps] = useState(10);
  const [skipEmpty, setSkipEmpty] = useState(true);

  const loadFrames = async (files: File[]) => {
    setError(null);
    try {
      const first = files[0];
      const bytes = await blobBytes(first);
      if (files.length === 1 && isGif(bytes)) {
        const gif = decodeGif(bytes);
        setFrames(gif.map((f) => ({ image: f.image, delay: f.delay })));
        setFromGif(true);
        setShrinkOn(true);
        setColumns(Math.min(gif.length, gif.length > 16 ? 8 : gif.length));
      } else {
        const sorted = [...files].sort(byName);
        const images = await Promise.all(sorted.map((f) => decodeImage(f)));
        setFrames(images.map((image) => ({ image, delay: 1000 / pngFps })));
        setFromGif(false);
        setColumns(Math.min(images.length, images.length > 16 ? 8 : images.length));
      }
      setMakeName(baseName(first.name, "sprite"));
    } catch {
      setError("Those files couldn't be read. Use one animated GIF, or PNG frames.");
    }
  };

  const loadSheet = async (files: File[]) => {
    setError(null);
    try {
      const img = await decodeImage(files[0]);
      setSheet(img);
      setSlice(guessSlice(img));
      setSplitName(baseName(files[0].name, "sheet"));
    } catch {
      setError("That file couldn't be read as a picture. Use a PNG sprite sheet.");
    }
  };

  // Frames typed in as PNGs play at the chosen speed; a GIF keeps its own delays.
  // GIFs are often exported enlarged (8×, 16×): found here, and shrunk back to true pixels unless turned off.
  const enlarged = useMemo(() => (frames.length ? blockScale(frames.map((f) => f.image)) : 1), [frames]);
  const timed = useMemo(
    () =>
      frames.map((f) => ({
        image: shrinkOn ? shrink(f.image, enlarged) : f.image,
        delay: fromGif ? f.delay : 1000 / pngFps,
      })),
    [frames, fromGif, pngFps, shrinkOn, enlarged],
  );
  const packed = useMemo(() => (timed.length ? packSheet(timed, columns, padding) : null), [timed, columns, padding]);

  const cells = useMemo(() => (sheet ? sliceCells(sheet.width, sheet.height, slice) : []), [sheet, slice]);
  const cut = useMemo(() => (sheet ? cutFrames(sheet, cells, 1000 / fps, skipEmpty) : []), [sheet, cells, fps, skipEmpty]);
  // The cells that hold frames, for the data files (empty ones skipped the same way as the frames).
  const kept = useMemo(() => {
    if (!sheet || !skipEmpty) return cells;
    return cells.filter((c) => {
      for (let y = c.y; y < c.y + c.h; y++)
        for (let x = c.x; x < c.x + c.w; x++) if (sheet.data[(y * sheet.width + x) * 4 + 3]) return true;
      return false;
    });
  }, [sheet, cells, skipEmpty]);

  // The sheet with its cells outlined, so people can see where the cuts fall.
  const overlay = useMemo(() => {
    if (!sheet) return null;
    const out = new ImageData(new Uint8ClampedArray(sheet.data), sheet.width, sheet.height);
    for (const c of cells) {
      const mark = (x: number, y: number) => {
        const i = (y * sheet.width + x) * 4;
        out.data.set([255, 74, 28, 255], i);
      };
      for (let x = c.x; x < c.x + c.w; x++) {
        mark(x, c.y);
        mark(x, c.y + c.h - 1);
      }
      for (let y = c.y; y < c.y + c.h; y++) {
        mark(c.x, y);
        mark(c.x + c.w - 1, y);
      }
    }
    return out;
  }, [sheet, cells]);

  const framePngZip = async (list: Frame[], name: string) => {
    const pad = String(list.length - 1).length;
    const entries = await Promise.all(
      list.map(async (f, i) => ({ path: `${name}/${name}-${String(i).padStart(pad, "0")}.png`, data: await blobBytes(await pngBlob(f.image)) })),
    );
    return zip(entries);
  };

  const sheetDownloads = (name: string, sheetImg: ImageData, list: Frame[], cellList: { x: number; y: number; w: number; h: number }[], gif: boolean) => {
    const delays = list.map((f) => f.delay);
    const [cw, ch] = cellSize(list);
    return (
      <div className="tool-actions">
        <OpenInOpenPixel
          tool={TOOL}
          file={name}
          problem={openPixelProblem(cw, ch, list.length)}
          make={() => {
            const [w, h] = [cw, ch];
            const images = list.map((f) => {
              const img = new ImageData(w, h);
              const src = new Uint32Array(f.image.data.buffer);
              const dst = new Uint32Array(img.data.buffer);
              const ox = Math.floor((w - f.image.width) / 2), oy = Math.floor((h - f.image.height) / 2);
              for (let y = 0; y < f.image.height; y++) for (let x = 0; x < f.image.width; x++) dst[(y + oy) * w + x + ox] = src[y * f.image.width + x];
              return img;
            });
            return imagesToOpenPixel(name, images, delays);
          }}
        />
        <div className="tool-saves">
          <SaveButton tool={TOOL} format="sheet-png" label="Sprite sheet PNG" file={`${name}.png`} make={() => pngBlob(sheetImg)} />
          {gif ? (
            <SaveButton
              tool={TOOL}
              format="gif"
              label="Animated GIF"
              file={`${name}.gif`}
              make={() => new Blob([encodeGif(list.map((f) => ({ image: f.image, delay: f.delay })))], { type: "image/gif" })}
            />
          ) : null}
          <SaveButton tool={TOOL} format="frames-zip" label="Frames (ZIP)" file={`${name}-frames.zip`} make={() => framePngZip(list, name)} />
          <SaveButton
            tool={TOOL}
            format="json"
            label="JSON (Aseprite, Phaser)"
            file={`${name}.json`}
            type="application/json"
            make={() => asepriteJson(`${name}.png`, sheetImg.width, sheetImg.height, cellList, delays, name)}
          />
          <SaveButton
            tool={TOOL}
            format="godot"
            label="Godot SpriteFrames"
            file={`${name}.tres`}
            type="text/plain"
            make={() => godotSpriteFrames(`${name}.png`, cellList, delays, name)}
          />
        </div>
        <p className="tool-note">
          Frames keep their place in the cell (no trimming), so nothing shifts between frames. Godot: put the PNG and
          the .tres file in the same folder of your project and load the .tres in an AnimatedSprite2D. Unity: slice
          the PNG in the Sprite Editor by cell size {cw} × {ch}.
        </p>
      </div>
    );
  };

  const num = (v: string, min = 0) => Math.max(min, Math.floor(+v || 0));

  return (
    <div>
      <div className="tool-tabs">
        <Seg<Tab>
          label="What to do"
          value={tab}
          onChange={(t) => {
            setTab(t);
            setError(null);
          }}
          options={[
            { id: "make", label: "GIF or frames → sprite sheet" },
            { id: "split", label: "Sprite sheet → GIF or frames" },
          ]}
        />
      </div>
      {tab === "make" ? (
        <div className="tool-grid">
          <div className="tool-side">
            <Dropzone
              accept="image/png,image/gif,image/webp"
              multiple
              label="Choose a GIF or frames"
              hint="One animated GIF, or several PNG frames (sorted by file name). Nothing is uploaded."
              onFiles={loadFrames}
              example={{
                label: "Try it with an animated knight",
                load: async () => {
                  const blob = await (await fetch("/explore/char-knight.gif")).blob();
                  await loadFrames([new File([blob], "knight.gif", { type: "image/gif" })]);
                  trackEvent("tool_example", { tool: TOOL });
                },
              }}
            />
            {error ? <p className="tool-error">{error}</p> : null}
            {frames.length ? (
              <div className="tool-controls">
                <Field label={`Columns: ${Math.min(columns, frames.length)}`} note={`${Math.ceil(frames.length / Math.max(1, Math.min(columns, frames.length)))} row(s).`}>
                  <input type="range" min={1} max={frames.length} value={Math.min(columns, frames.length)} onChange={(e) => setColumns(+e.target.value)} aria-label="Columns" />
                </Field>
                <Field label={`Space between frames: ${padding} px`}>
                  <input type="range" min={0} max={16} value={padding} onChange={(e) => setPadding(+e.target.value)} aria-label="Space between frames" />
                </Field>
                {enlarged > 1 ? (
                  <label className="tool-check">
                    <input type="checkbox" checked={shrinkOn} onChange={(e) => setShrinkOn(e.target.checked)} />
                    Shrink to true pixels (the frames are enlarged {enlarged}×)
                  </label>
                ) : null}
                {fromGif ? (
                  <p className="tool-note">Each frame keeps its own timing from the GIF ({[...new Set(frames.map((f) => f.delay))].join(", ")} ms).</p>
                ) : (
                  <Field label={`Speed: ${pngFps} frames a second`}>
                    <input type="range" min={1} max={30} value={pngFps} onChange={(e) => setPngFps(+e.target.value)} aria-label="Frames a second" />
                  </Field>
                )}
              </div>
            ) : null}
          </div>
          <div className="tool-main">
            <div className="tool-compare">
              <div>
                <h2 className="tool-h3">Animation</h2>
                {timed.length ? <Player frames={timed} /> : <Preview image={null} label="" />}
              </div>
              <div>
                <h2 className="tool-h3">Sprite sheet</h2>
                <Preview image={packed?.sheet ?? null} max={360} label="The sprite sheet" />
              </div>
            </div>
            {packed ? sheetDownloads(makeName, packed.sheet, timed, packed.cells, !fromGif) : null}
          </div>
        </div>
      ) : (
        <div className="tool-grid">
          <div className="tool-side">
            <Dropzone
              accept="image/png,image/webp,image/gif"
              label="Choose a sprite sheet"
              hint="A PNG with the frames in a grid. Nothing is uploaded."
              onFiles={loadSheet}
              example={{
                label: "Try it with a knight's sprite sheet",
                load: async () => {
                  const blob = await (await fetch("/explore/char-knight.png")).blob();
                  await loadSheet([new File([blob], "knight-sheet.png", { type: "image/png" })]);
                  trackEvent("tool_example", { tool: TOOL });
                },
              }}
            />
            {error ? <p className="tool-error">{error}</p> : null}
            {sheet ? (
              <div className="tool-controls">
                <Field label="Frame size (px)" note={`${cells.length} cells found${skipEmpty && kept.length !== cells.length ? `, ${kept.length} with something in them` : ""}.`}>
                  <input type="number" min={1} value={slice.w} onChange={(e) => setSlice({ ...slice, w: num(e.target.value, 1) })} aria-label="Frame width" />
                  ×
                  <input type="number" min={1} value={slice.h} onChange={(e) => setSlice({ ...slice, h: num(e.target.value, 1) })} aria-label="Frame height" />
                </Field>
                <Field label="Or columns × rows">
                  <input
                    type="number"
                    min={1}
                    value={Math.max(1, Math.round((sheet.width - slice.ox + slice.gap) / (slice.w + slice.gap)))}
                    onChange={(e) => {
                      const n = num(e.target.value, 1);
                      setSlice({ ...slice, w: Math.max(1, Math.floor((sheet.width - slice.ox - slice.gap * (n - 1)) / n)) });
                    }}
                    aria-label="Columns"
                  />
                  ×
                  <input
                    type="number"
                    min={1}
                    value={Math.max(1, Math.round((sheet.height - slice.oy + slice.gap) / (slice.h + slice.gap)))}
                    onChange={(e) => {
                      const n = num(e.target.value, 1);
                      setSlice({ ...slice, h: Math.max(1, Math.floor((sheet.height - slice.oy - slice.gap * (n - 1)) / n)) });
                    }}
                    aria-label="Rows"
                  />
                </Field>
                <Field label="Offset and gap (px)" note="Where the first frame starts, and the space between frames.">
                  <input type="number" min={0} value={slice.ox} onChange={(e) => setSlice({ ...slice, ox: num(e.target.value) })} aria-label="Offset from the left" />
                  <input type="number" min={0} value={slice.oy} onChange={(e) => setSlice({ ...slice, oy: num(e.target.value) })} aria-label="Offset from the top" />
                  <input type="number" min={0} value={slice.gap} onChange={(e) => setSlice({ ...slice, gap: num(e.target.value) })} aria-label="Gap between frames" />
                </Field>
                <Field label={`Speed: ${fps} frames a second`}>
                  <input type="range" min={1} max={30} value={fps} onChange={(e) => setFps(+e.target.value)} aria-label="Frames a second" />
                </Field>
                <label className="tool-check">
                  <input type="checkbox" checked={skipEmpty} onChange={(e) => setSkipEmpty(e.target.checked)} />
                  Skip empty frames
                </label>
              </div>
            ) : null}
          </div>
          <div className="tool-main">
            <div className="tool-compare">
              <div>
                <h2 className="tool-h3">Sheet and cuts</h2>
                <Preview image={overlay} max={360} label="The sprite sheet with the frame cuts outlined" />
              </div>
              <div>
                <h2 className="tool-h3">Animation</h2>
                {cut.length ? <Player frames={cut} /> : <Preview image={null} label="" />}
              </div>
            </div>
            {sheet && cut.length ? sheetDownloads(splitName, sheet, cut, kept, true) : null}
          </div>
        </div>
      )}
    </div>
  );
}
