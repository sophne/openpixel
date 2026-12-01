"use client";

import { useMemo, useState } from "react";
import { Dropzone, Field, OpenInOpenPixel, Preview, SaveButton, Seg, useLater } from "@/components/tools/ToolBits";
import {
  PRESET_PALETTES,
  autoPalette,
  clearBackground,
  clusterPalette,
  colorsOfImage,
  compact,
  indexedToImage,
  mapToPalette,
  parsePaletteText,
  presetColors,
  rgbToHex,
  type Dither,
  type Rgb,
} from "@/lib/tools/color";
import { baseName, openPixelProblem, toOpenPixelFile } from "@/lib/tools/openpixel";
import { decodeImage, detectGrid, downscale, fitSize, gridFor, pngBlob, sampleGrid, type Grid } from "@/lib/tools/raster";

type Mode = "photo" | "fix";
type Source = { image: ImageData; name: string; grid: Grid | null };

const TOOL = "image-to-pixel-art";

/** A blurry, JPEG-damaged enlargement of a 32×32 sprite: what image generators and upscalers hand people. */
async function exampleImage(): Promise<ImageData> {
  const sprite = await decodeImage(await (await fetch("/explore/char-frog.png")).blob());
  const k = 19;
  const c = document.createElement("canvas");
  c.width = sprite.width * k + 7;
  c.height = sprite.height * k + 5;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#f4efe6";
  ctx.fillRect(0, 0, c.width, c.height);
  const small = document.createElement("canvas");
  small.width = sprite.width;
  small.height = sprite.height;
  small.getContext("2d")!.putImageData(sprite, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.filter = "blur(1.6px)";
  ctx.drawImage(small, 4, 3, sprite.width * k, sprite.height * k);
  const jpeg = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/jpeg", 0.55));
  return decodeImage(jpeg);
}

export default function PixelConverter() {
  const [src, setSrc] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("photo");
  const [width, setWidth] = useState(64);
  const [cell, setCell] = useState(8);
  const [paletteId, setPaletteId] = useState("auto");
  const [count, setCount] = useState(16);
  const [customText, setCustomText] = useState("");
  const [dither, setDither] = useState<Dither>("none");
  const [strength, setStrength] = useState(0.8);
  const [removeBg, setRemoveBg] = useState(false);
  const [scale, setScale] = useState(8);

  const load = (image: ImageData, name: string) => {
    const grid = detectGrid(image);
    setSrc({ image, name, grid });
    setError(null);
    if (grid) {
      setMode("fix");
      setCell(Math.round(grid.size * 10) / 10);
      setPaletteId("auto");
      setCount(32);
    } else {
      setMode("photo");
      setWidth(Math.min(64, image.width));
      setCount(16);
    }
  };

  const onFiles = async (files: File[]) => {
    try {
      load(await decodeImage(files[0]), files[0].name);
    } catch {
      setError("That file couldn't be read as a picture. Try a PNG, JPEG, WebP or GIF.");
    }
  };

  const custom = useMemo(() => parsePaletteText(customText), [customText]);

  const result = useLater(() => {
    if (!src) return null;
    let base: ImageData;
    if (mode === "fix") {
      const g = src.grid && Math.abs(src.grid.size - cell) < 0.05 ? src.grid : gridFor(src.image, cell, 0, 0);
      base = sampleGrid(src.image, g);
    } else {
      const [w, h] = fitSize(src.image.width, src.image.height, Math.min(width, src.image.width));
      base = downscale(src.image, w, h);
    }
    const palette: Rgb[] =
      paletteId === "auto" ? (mode === "fix" ? clusterPalette(base, 0.06, count) : autoPalette(base, count)) : paletteId === "custom" ? (custom.length ? custom : autoPalette(base, count)) : presetColors(paletteId);
    let idx = mapToPalette(base, palette, dither, strength);
    if (removeBg) idx = clearBackground(idx, base.width, base.height);
    const c = compact(idx, palette);
    return { image: indexedToImage(c.idx, base.width, base.height, c.palette), idx: c.idx, palette: c.palette, w: base.width, h: base.height };
  }, [src, mode, width, cell, paletteId, count, custom, dither, strength, removeBg]);

  const name = baseName(src?.name, "pixel-art");
  const problem = result ? openPixelProblem(result.w, result.h) : null;
  const maxScale = result ? Math.max(1, Math.floor(4096 / Math.max(result.w, result.h))) : 1;
  const k = Math.min(scale, maxScale);

  return (
    <div className="tool-grid">
      <div className="tool-side">
        <Dropzone
          accept="image/*"
          label="Choose a picture"
          hint="Or drop or paste it here. PNG, JPEG, WebP or GIF. It stays on your computer."
          onFiles={onFiles}
          example={{
            label: "Try it on a blurry AI-style sprite",
            load: async () => load(await exampleImage(), "frog-example.jpg"),
          }}
        />
        {error ? <p className="tool-error">{error}</p> : null}

        {src ? (
          <div className="tool-controls">
            <Field
              label="Picture"
              note={
                mode === "fix"
                  ? src.grid
                    ? `Found a pixel grid: each art pixel is about ${src.grid.size.toFixed(1)} screen pixels.`
                    : "No clear grid found: set the size of one art pixel."
                  : "Scales the picture down by averaging, then snaps every pixel to the palette."
              }
            >
              <Seg<Mode>
                label="What kind of picture"
                value={mode}
                onChange={setMode}
                options={[
                  { id: "photo", label: "Photo or drawing" },
                  { id: "fix", label: "Fix pixel art (AI, upscaled)" },
                ]}
              />
            </Field>

            {mode === "photo" ? (
              <Field label={`Width: ${Math.min(width, src.image.width)} pixels`}>
                <input
                  type="range"
                  min={8}
                  max={Math.min(256, src.image.width)}
                  value={Math.min(width, src.image.width)}
                  onChange={(e) => setWidth(+e.target.value)}
                  aria-label="Width in pixels"
                />
              </Field>
            ) : (
              <Field label="One art pixel, in screen pixels">
                <input
                  type="number"
                  min={1.5}
                  max={128}
                  step={0.1}
                  value={cell}
                  onChange={(e) => setCell(Math.max(1.5, +e.target.value || 1.5))}
                  aria-label="Size of one art pixel"
                />
                {src.grid ? (
                  <button type="button" className="tool-link" onClick={() => setCell(Math.round(src.grid!.size * 10) / 10)}>
                    Use the detected size
                  </button>
                ) : null}
              </Field>
            )}

            <Field label="Palette">
              <select value={paletteId} onChange={(e) => setPaletteId(e.target.value)} aria-label="Palette">
                <option value="auto">Best colours for this picture</option>
                {PRESET_PALETTES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="custom">My own colours (Lospec, .hex, .gpl)</option>
              </select>
            </Field>

            {paletteId === "auto" || (paletteId === "custom" && !custom.length) ? (
              <Field label={mode === "fix" && paletteId === "auto" ? `Up to ${count} colours` : `Colours: ${count}`}>
                <input type="range" min={2} max={64} value={count} onChange={(e) => setCount(+e.target.value)} aria-label="Number of colours" />
              </Field>
            ) : null}

            {paletteId === "custom" ? (
              <Field
                label="Your colours"
                note={
                  custom.length
                    ? `${custom.length} colours read.`
                    : "Paste hex codes (copy a palette from lospec.com as HEX), or open a .hex, .gpl, .pal or palette PNG."
                }
              >
                <textarea
                  rows={3}
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  placeholder="#1a1c2c #5d275d #b13e53 #ef7d57 …"
                  aria-label="Palette colours"
                />
                <label className="tool-link">
                  Open a palette file
                  <input
                    type="file"
                    className="sr-only"
                    accept=".hex,.gpl,.pal,.txt,image/png"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.type === "image/png") setCustomText(colorsOfImage(await decodeImage(f)).map(rgbToHex).join(" "));
                      else setCustomText(await f.text());
                      e.target.value = "";
                    }}
                  />
                </label>
              </Field>
            ) : null}

            <Field label="Dithering">
              <Seg<Dither>
                label="Dithering"
                value={dither}
                onChange={setDither}
                options={[
                  { id: "none", label: "None" },
                  { id: "ordered", label: "Ordered" },
                  { id: "floyd", label: "Diffused" },
                ]}
              />
            </Field>
            {dither !== "none" ? (
              <Field label={`Dither strength: ${Math.round(strength * 100)}%`}>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={strength}
                  onChange={(e) => setStrength(+e.target.value)}
                  aria-label="Dither strength"
                />
              </Field>
            ) : null}

            <label className="tool-check">
              <input type="checkbox" checked={removeBg} onChange={(e) => setRemoveBg(e.target.checked)} />
              Make the background transparent
            </label>
          </div>
        ) : null}
      </div>

      <div className="tool-main">
        <div className="tool-compare">
          <div>
            <h2 className="tool-h3">Before</h2>
            <Preview image={src?.image ?? null} max={360} label="The picture you chose" />
          </div>
          <div>
            <h2 className="tool-h3">Pixel art</h2>
            <Preview image={result?.image ?? null} max={360} label="The pixel art result" />
          </div>
        </div>

        {result ? (
          <>
            <div className="tool-swatches" aria-label={`${result.palette.length} colours`}>
              {result.palette.map((c) => (
                <span key={c.join()} title={rgbToHex(c)} style={{ background: rgbToHex(c) }} />
              ))}
            </div>
            <div className="tool-actions">
              <OpenInOpenPixel
                tool={TOOL}
                file={name}
                problem={problem}
                make={() => toOpenPixelFile({ name, width: result.w, height: result.h, palette: result.palette, frames: [result.idx] })}
              />
              <div className="tool-saves">
                <SaveButton tool={TOOL} format="png" label="PNG (1×)" file={`${name}.png`} make={() => pngBlob(result.image)} />
                <SaveButton tool={TOOL} format="png-scaled" label={`PNG (${k}×)`} file={`${name}-${k}x.png`} make={() => pngBlob(result.image, k)} />
                <select value={scale} onChange={(e) => setScale(+e.target.value)} aria-label="Scale for the enlarged PNG">
                  {[2, 4, 8, 10, 16, 20, 32].filter((s) => s <= maxScale).map((s) => (
                    <option key={s} value={s}>
                      {s}×
                    </option>
                  ))}
                </select>
                <SaveButton
                  tool={TOOL}
                  format="hex"
                  label="Palette (.hex)"
                  file={`${name}-palette.hex`}
                  type="text/plain"
                  make={() => result.palette.map((c) => rgbToHex(c).slice(1)).join("\n") + "\n"}
                />
              </div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
