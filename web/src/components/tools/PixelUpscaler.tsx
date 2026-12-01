"use client";

import { useMemo, useState } from "react";
import { Dropzone, Field, OpenInOpenPixel, Preview, SaveButton, Seg, useLater } from "@/components/tools/ToolBits";
import { trackEvent } from "@/lib/consent";
import { hexToRgb } from "@/lib/tools/color";
import { decodeGif, encodeGif, isGif, type GifFrame } from "@/lib/tools/gif";
import { baseName, imagesToOpenPixel, openPixelProblem } from "@/lib/tools/openpixel";
import { blobBytes, blockScale, decodeImage, pad, pngBlob, shrink, upscale, type Upscaler } from "@/lib/tools/raster";

const TOOL = "pixel-art-upscaler";

type SizeMode = "factor" | "fit";

/** Canvas sizes people post pixel art at. The art is scaled by the largest whole number that fits, then centred. */
const TARGETS: { id: string; label: string; w: number; h: number }[] = [
  { id: "ig-square", label: "Instagram square (1080 × 1080)", w: 1080, h: 1080 },
  { id: "ig-portrait", label: "Instagram portrait (1080 × 1350)", w: 1080, h: 1350 },
  { id: "wide", label: "X, Bluesky, YouTube (16:9, 1920 × 1080)", w: 1920, h: 1080 },
  { id: "emote", label: "Emoji and emotes (128 × 128)", w: 128, h: 128 },
  { id: "phone", label: "Phone wallpaper (1080 × 1920)", w: 1080, h: 1920 },
  { id: "4k", label: "4K wallpaper (3840 × 2160)", w: 3840, h: 2160 },
];

const MAX_SIDE = 4096;
/** Animated results are kept smaller: every frame is held in memory and written to the GIF. */
const MAX_ANIMATED_SIDE = 2048;

export default function PixelUpscaler() {
  const [frames, setFrames] = useState<GifFrame[] | null>(null);
  const [name, setName] = useState("pixel-art");
  const [error, setError] = useState<string | null>(null);
  const [shrinkOn, setShrinkOn] = useState(true);
  const [method, setMethod] = useState<Upscaler>("nearest");
  const [mode, setMode] = useState<SizeMode>("factor");
  const [factor, setFactor] = useState(8);
  const [target, setTarget] = useState(TARGETS[0].id);
  const [transparent, setTransparent] = useState(false);
  const [bg, setBg] = useState("#1e1e1e");

  const load = async (file: File) => {
    setError(null);
    try {
      const bytes = await blobBytes(file);
      if (isGif(bytes)) setFrames(decodeGif(bytes, 400));
      else setFrames([{ image: await decodeImage(file), delay: 100 }]);
      setName(baseName(file.name, "pixel-art"));
      setShrinkOn(true);
    } catch {
      setError("That file couldn't be read as a picture. Try a PNG or GIF.");
    }
  };

  const enlarged = useMemo(() => (frames ? blockScale(frames.map((f) => f.image)) : 1), [frames]);
  /** The art at its true size: one pixel per art pixel. */
  const art = useMemo(() => (frames ? frames.map((f) => ({ ...f, image: shrinkOn ? shrink(f.image, enlarged) : f.image })) : null), [frames, shrinkOn, enlarged]);
  const animated = (art?.length ?? 0) > 1;
  const w = art?.[0].image.width ?? 1, h = art?.[0].image.height ?? 1;
  const maxSide = animated ? MAX_ANIMATED_SIDE : MAX_SIDE;
  const maxFactor = Math.max(1, Math.floor(maxSide / Math.max(w, h)));
  const factors = [2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64].filter((f) => f <= maxFactor);

  const t = TARGETS.find((x) => x.id === target)!;
  const k = mode === "factor" ? Math.min(factor, maxFactor) : Math.max(1, Math.min(maxFactor, Math.floor(Math.min(t.w / w, t.h / h))));
  const fill = transparent ? null : hexToRgb(bg);

  const result = useLater(() => {
    if (!art) return null;
    return art.map((f) => {
      const big = upscale(f.image, k, method);
      return { image: mode === "fit" && t.w <= maxSide && t.h <= maxSide ? pad(big, t.w, t.h, fill) : big, delay: f.delay };
    });
  }, [art, k, method, mode, target, transparent, bg]);

  return (
    <div className="tool-grid">
      <div className="tool-side">
        <Dropzone
          accept="image/png,image/gif,image/webp,image/bmp"
          label="Choose pixel art"
          hint="A PNG or an animated GIF, at any size. It stays on your computer."
          onFiles={(f) => load(f[0])}
          example={{
            label: "Try it with a 32 × 32 frog",
            load: async () => {
              const blob = await (await fetch("/explore/char-frog.png")).blob();
              await load(new File([blob], "frog.png", { type: "image/png" }));
              trackEvent("tool_example", { tool: TOOL });
            },
          }}
        />
        {error ? <p className="tool-error">{error}</p> : null}
        {art ? (
          <div className="tool-controls">
            {enlarged > 1 ? (
              <label className="tool-check">
                <input type="checkbox" checked={shrinkOn} onChange={(e) => setShrinkOn(e.target.checked)} />
                Start from true pixels (this is already enlarged {enlarged}×)
              </label>
            ) : null}
            <Field
              label="Method"
              note={
                method === "nearest"
                  ? "Every pixel becomes a square block. Exactly the art, only bigger."
                  : "Rounds off diagonal steps, with no new colours. Best on art with clean outlines; works in steps of 2 or 3."
              }
            >
              <Seg<Upscaler>
                label="Scaling method"
                value={method}
                onChange={setMethod}
                options={[
                  { id: "nearest", label: "Crisp (nearest)" },
                  { id: "scale2x", label: "Scale2x" },
                  { id: "scale3x", label: "Scale3x" },
                ]}
              />
            </Field>
            <Field label="Size">
              <Seg<SizeMode>
                label="How to choose the size"
                value={mode}
                onChange={setMode}
                options={[
                  { id: "factor", label: "Times bigger" },
                  { id: "fit", label: "For a site" },
                ]}
              />
            </Field>
            {mode === "factor" ? (
              <Field label="Scale">
                <select value={Math.min(factor, maxFactor)} onChange={(e) => setFactor(+e.target.value)} aria-label="Scale">
                  {factors.map((f) => (
                    <option key={f} value={f}>
                      {f}× ({w * f} × {h * f} px)
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <>
                <Field label="Canvas" note={`Scaled ${k}× (the largest whole number that fits), then centred.`}>
                  <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Canvas size">
                    {TARGETS.filter((x) => x.w <= maxSide && x.h <= maxSide).map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Background">
                  <input type="color" value={bg} onChange={(e) => setBg(e.target.value)} aria-label="Background colour" disabled={transparent} />
                  <label className="tool-check">
                    <input type="checkbox" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} />
                    Transparent
                  </label>
                </Field>
              </>
            )}
          </div>
        ) : null}
      </div>

      <div className="tool-main">
        <div className="tool-compare">
          <div>
            <h2 className="tool-h3">Your art</h2>
            <Preview image={art?.[0].image ?? null} max={360} label="Your pixel art" />
          </div>
          <div>
            <h2 className="tool-h3">Upscaled</h2>
            <Preview image={result?.[0].image ?? null} max={360} label="The upscaled pixel art" />
          </div>
        </div>
        {result && art ? (
          <div className="tool-actions">
            <OpenInOpenPixel
              tool={TOOL}
              file={name}
              problem={openPixelProblem(w, h, art.length)}
              make={() => imagesToOpenPixel(name, art.map((f) => f.image), art.map((f) => f.delay))}
            />
            <div className="tool-saves">
              {animated ? (
                <SaveButton
                  tool={TOOL}
                  format="gif"
                  label={`Animated GIF (${result[0].image.width} × ${result[0].image.height})`}
                  file={`${name}-${k}x.gif`}
                  make={() => new Blob([encodeGif(result)], { type: "image/gif" })}
                />
              ) : (
                <SaveButton
                  tool={TOOL}
                  format="png"
                  label={`PNG (${result[0].image.width} × ${result[0].image.height})`}
                  file={`${name}-${k}x.png`}
                  make={() => pngBlob(result[0].image)}
                />
              )}
              <SaveButton tool={TOOL} format="png-1x" label="PNG at 1×" file={`${name}-1x.png`} make={() => pngBlob(art[0].image)} />
            </div>
            <p className="tool-note">
              Post the file as it is. Sites shrink big pictures with smoothing, so an upload at or a little above the
              size they show keeps the edges sharp, and whole-number scaling means every art pixel stays the same size.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
