"use client";

import { useMemo, useState } from "react";
import Sprite from "@/components/Sprite";
import BeforeAfter from "@/components/tools/BeforeAfter";
import {
  OpenInOpenPixel,
  SaveButton,
  Seg,
  useImageFiles,
  useLater,
  type FileSource,
} from "@/components/tools/ToolBits";
import { trackEvent } from "@/lib/consent";
import { featureArt } from "@/lib/feature-art";
import {
  PRESET_PALETTES,
  autoPalette,
  clusterPalette,
  colorsOfImage,
  compact,
  indexedToImage,
  mapToPalette,
  parsePaletteText,
  presetColors,
  rgbToHex,
  type Rgb,
} from "@/lib/tools/color";
import { baseName, openPixelProblem, toOpenPixelFile } from "@/lib/tools/openpixel";
import {
  decodeImage,
  detectGrid,
  downscale,
  fitSize,
  gridFor,
  pngBlob,
  sampleGrid,
  type Grid,
} from "@/lib/tools/raster";

type Mode = "photo" | "fix";
type Source = { image: ImageData; name: string; grid: Grid | null };

const TOOL = "image-to-pixel-art";

/**
 * This tool's own PostHog events, so it stands apart from the other tools:
 * - image_to_pixel_art_upload: a picture was added (or failed to read). Never the file name.
 * - image_to_pixel_art_download: a PNG, palette or .openpixel file was saved, with the settings that made it.
 * Every value is a string, like the site's other events.
 */
const EVENT = { upload: "image_to_pixel_art_upload", download: "image_to_pixel_art_download" };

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
  const [scale, setScale] = useState(1);

  const load = (image: ImageData, name: string, source: FileSource | "example", fileType: string) => {
    const grid = detectGrid(image);
    setSrc({ image, name, grid });
    setError(null);
    trackEvent(EVENT.upload, {
      result: "ok",
      source,
      file_type: fileType,
      width: String(image.width),
      height: String(image.height),
      detected: grid ? "pixel_art" : "photo",
    });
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

  const onFiles = async (files: File[], source: FileSource) => {
    const file = files[0];
    try {
      load(await decodeImage(file), file.name, source, file.type || "unknown");
    } catch {
      trackEvent(EVENT.upload, { result: "unreadable", source, file_type: file.type || "unknown" });
      setError("That file couldn't be read as a picture. Try a PNG, JPEG, WebP or GIF.");
    }
  };

  const files = useImageFiles({ accept: "image/*", onFiles });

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
      paletteId === "auto"
        ? mode === "fix"
          ? clusterPalette(base, 0.06, count)
          : autoPalette(base, count)
        : paletteId === "custom"
          ? custom.length
            ? custom
            : autoPalette(base, count)
          : presetColors(paletteId);
    const c = compact(mapToPalette(base, palette), palette);
    return {
      image: indexedToImage(c.idx, base.width, base.height, c.palette),
      idx: c.idx,
      palette: c.palette,
      w: base.width,
      h: base.height,
    };
  }, [src, mode, width, cell, paletteId, count, custom]);

  const name = baseName(src?.name, "pixel-art");
  const problem = result ? openPixelProblem(result.w, result.h) : null;
  const maxScale = result ? Math.max(1, Math.floor(4096 / Math.max(result.w, result.h))) : 1;
  const k = Math.min(scale, maxScale);
  const tracked = (format: "png" | "hex" | "openpixel") => () =>
    result &&
    trackEvent(EVENT.download, {
      format,
      scale: format === "png" ? `${k}x` : "",
      mode,
      palette: paletteId,
      colours: String(result.palette.length),
      width: String(result.w),
      height: String(result.h),
    });

  const ready = Boolean(src);
  const sizeLabel = src ? Math.min(width, src.image.width) : width;

  return (
    <div className={`px-studio${ready ? "" : " empty"}`}>
      <div className={`px-stage${files.over ? " over" : ""}`} {...files.dropProps}>
        {files.input}
        {src ? (
          <BeforeAfter before={src.image} after={result?.image ?? null}>
            <button type="button" className="button small" onClick={files.open}>
              New picture
            </button>
          </BeforeAfter>
        ) : (
          <div className="px-empty">
            <Sprite art={featureArt.import} scale={4} label="" />
            <h2>Drop, paste or choose a picture</h2>
            <p>PNG, JPEG, WebP or GIF. It never leaves your computer.</p>
            <div className="row-buttons center">
              <button type="button" className="button primary large" onClick={files.open}>
                Choose a picture
              </button>
              <button
                type="button"
                className="button large"
                onClick={async () => load(await exampleImage(), "frog-example.jpg", "example", "image/jpeg")}
              >
                Try an example
              </button>
            </div>
          </div>
        )}
        {error ? <p className="tool-error px-error">{error}</p> : null}
      </div>

      <aside className="px-panel" aria-label="Settings" inert={!ready}>
        <div className="px-settings">
          <div className="px-group">
            <Seg<Mode>
              label="What kind of picture"
              value={mode}
              onChange={setMode}
              options={[
                { id: "photo", label: "Photo or drawing" },
                { id: "fix", label: "Fix pixel art" },
              ]}
            />
            {mode === "fix" ? (
              <p className="px-hint">
                {src?.grid
                  ? `Pixel grid found: ${src.grid.size.toFixed(1)} px per art pixel.`
                  : "No grid found: set the pixel size."}
              </p>
            ) : null}
          </div>

          <div className="px-group">
            {mode === "photo" ? (
              <Range
                label="Width"
                value={`${sizeLabel} px`}
                min={8}
                max={Math.max(8, Math.min(256, src?.image.width ?? 256))}
                step={1}
                current={sizeLabel}
                onChange={setWidth}
              />
            ) : (
              <div className="px-row">
                <label className="px-label" htmlFor="px-cell">
                  Pixel size
                </label>
                <div className="px-inline">
                  {src?.grid ? (
                    <button
                      type="button"
                      className="tool-link"
                      onClick={() => setCell(Math.round(src.grid!.size * 10) / 10)}
                    >
                      Auto
                    </button>
                  ) : null}
                  <input
                    id="px-cell"
                    type="number"
                    min={1.5}
                    max={128}
                    step={0.1}
                    value={cell}
                    onChange={(e) => setCell(Math.max(1.5, +e.target.value || 1.5))}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="px-group">
            <div className="px-row">
              <label className="px-label" htmlFor="px-palette">
                Palette
              </label>
            </div>
            <select id="px-palette" value={paletteId} onChange={(e) => setPaletteId(e.target.value)}>
              <option value="auto">Best for this picture</option>
              {PRESET_PALETTES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="custom">My own (Lospec, .hex, .gpl)</option>
            </select>
            {paletteId === "auto" || (paletteId === "custom" && !custom.length) ? (
              <Range
                label={mode === "fix" && paletteId === "auto" ? "Up to" : "Colours"}
                value={`${count} colours`}
                min={2}
                max={64}
                step={1}
                current={count}
                onChange={setCount}
              />
            ) : null}
            {paletteId === "custom" ? (
              <>
                <textarea
                  rows={3}
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  placeholder="Paste hex codes: #1a1c2c #5d275d …"
                  aria-label="Palette colours"
                />
                <div className="px-row">
                  <span className="px-hint">
                    {custom.length ? `${custom.length} colours read` : "Copy a Lospec palette as HEX"}
                  </span>
                  <label className="tool-link">
                    Open a file
                    <input
                      type="file"
                      className="sr-only"
                      accept=".hex,.gpl,.pal,.txt,image/png"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        if (f.type === "image/png")
                          setCustomText(
                            colorsOfImage(await decodeImage(f))
                              .map(rgbToHex)
                              .join(" "),
                          );
                        else setCustomText(await f.text());
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              </>
            ) : null}
            {result ? (
              <div className="tool-swatches px-swatches" aria-label={`${result.palette.length} colours in the result`}>
                {result.palette.map((c) => (
                  <span key={c.join()} title={rgbToHex(c)} style={{ background: rgbToHex(c) }} />
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <div className="px-actions">
          <div className="px-download">
            <SaveButton
              tool={TOOL}
              format={k > 1 ? "png-scaled" : "png"}
              onSaved={tracked("png")}
              label="Download PNG"
              className="button primary"
              file={k > 1 ? `${name}-${k}x.png` : `${name}.png`}
              make={() => (result ? pngBlob(result.image, k) : "")}
            />
            <select value={Math.min(scale, maxScale)} onChange={(e) => setScale(+e.target.value)} aria-label="PNG size">
              {[1, 2, 4, 8, 16, 32]
                .filter((s) => s <= maxScale)
                .map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
            </select>
          </div>
          <OpenInOpenPixel
            compact
            tool={TOOL}
            onSaved={tracked("openpixel")}
            file={name}
            problem={problem}
            make={() =>
              result
                ? toOpenPixelFile({
                    name,
                    width: result.w,
                    height: result.h,
                    palette: result.palette,
                    frames: [result.idx],
                  })
                : ""
            }
          />
          <SaveButton
            tool={TOOL}
            format="hex"
            onSaved={tracked("hex")}
            label="Download the palette (.hex)"
            className="tool-link"
            file={`${name}-palette.hex`}
            type="text/plain"
            make={() => (result ? result.palette.map((c) => rgbToHex(c).slice(1)).join("\n") + "\n" : "")}
          />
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
  step,
  current,
  onChange,
}: {
  label: string;
  value: string;
  min: number;
  max: number;
  step: number;
  current: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="px-range">
      <span className="px-row">
        <span className="px-label">{label}</span>
        <span className="px-value">{value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={current} onChange={(e) => onChange(+e.target.value)} />
    </label>
  );
}
