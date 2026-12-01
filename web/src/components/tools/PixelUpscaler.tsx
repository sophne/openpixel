"use client";

import { useId, useMemo, useState } from "react";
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
import { decodeGif, encodeGif, isGif, type GifFrame } from "@/lib/tools/gif";
import { baseName, imagesToOpenPixel, openPixelProblem } from "@/lib/tools/openpixel";
import { blobBytes, blockScale, decodeImage, pngBlob, shrink, upscale, type Upscaler } from "@/lib/tools/raster";

const TOOL = "pixel-art-upscaler";
type Look = "crisp" | "smooth";

/**
 * This tool's own PostHog events, so it stands apart from the other tools:
 * - pixel_art_upscaler_upload: art was added (or failed to read), never its name.
 * - pixel_art_upscaler_download: a PNG, GIF, 1× PNG or .openpixel file was saved, with how it was made.
 * Every value is a string, like the site's other events.
 */
const EVENT = { upload: "pixel_art_upscaler_upload", download: "pixel_art_upscaler_download" };

const MAX_SIDE = 4096;
/** Animated results are kept smaller: every frame is held in memory and written to the GIF. */
const MAX_ANIMATED_SIDE = 2048;
const FACTORS = [2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64];
/** Without a choice, the art comes out about this big: a good size to post or use. */
const DEFAULT_SIDE = 1024;

/** Smooth works in steps of 2 or 3 (Scale2x, Scale3x); the rest of the way is whole-number nearest neighbour. */
const methodFor = (look: Look, k: number): Upscaler =>
  look === "crisp" ? "nearest" : k % 2 === 0 ? "scale2x" : k % 3 === 0 ? "scale3x" : "nearest";

export default function PixelUpscaler() {
  const [frames, setFrames] = useState<GifFrame[] | null>(null);
  const [name, setName] = useState("pixel-art");
  const [error, setError] = useState<string | null>(null);
  const [look, setLook] = useState<Look>("crisp");
  /** Chosen by hand; until then, the size that comes closest to DEFAULT_SIDE. */
  const [factor, setFactor] = useState<number | null>(null);

  const load = async (file: File, source: FileSource | "example") => {
    setError(null);
    const base = { source, file_type: file.type || "unknown" };
    try {
      const bytes = await blobBytes(file);
      const list = isGif(bytes) ? decodeGif(bytes, 400) : [{ image: await decodeImage(file), delay: 100 }];
      const scale = blockScale(list.map((f) => f.image));
      setFrames(list);
      setName(baseName(file.name, "pixel-art"));
      setFactor(null);
      trackEvent(EVENT.upload, {
        ...base,
        result: "ok",
        frames: String(list.length),
        width: String(Math.round(list[0].image.width / scale)),
        height: String(Math.round(list[0].image.height / scale)),
        enlarged: String(scale),
      });
    } catch {
      setError("That file couldn't be read as a picture. Try a PNG or GIF.");
      trackEvent(EVENT.upload, { ...base, result: "unreadable" });
    }
  };

  const files = useImageFiles({
    accept: "image/png,image/gif,image/webp,image/bmp",
    onFiles: (f, source) => load(f[0], source),
  });

  // Art that is already enlarged (exported at 4× or 16×, say) is always read back at its true pixels.
  const enlarged = useMemo(() => (frames ? blockScale(frames.map((f) => f.image)) : 1), [frames]);
  const art = useMemo(
    () => (frames ? frames.map((f) => ({ ...f, image: shrink(f.image, enlarged) })) : null),
    [frames, enlarged],
  );
  const animated = (art?.length ?? 0) > 1;
  const w = art?.[0].image.width ?? 1;
  const h = art?.[0].image.height ?? 1;
  const maxFactor = Math.max(1, Math.floor((animated ? MAX_ANIMATED_SIDE : MAX_SIDE) / Math.max(w, h)));
  const factors = FACTORS.filter((f) => f <= maxFactor);
  const fallback = factors.filter((f) => f * Math.max(w, h) <= DEFAULT_SIDE).at(-1) ?? factors[0] ?? 1;
  const k = factors.includes(factor ?? 0) ? factor! : fallback;
  const method = methodFor(look, k);

  const result = useLater(
    () => (art ? art.map((f) => ({ image: upscale(f.image, k, method), delay: f.delay })) : null),
    [art, k, method],
  );
  const ready = Boolean(art);
  const out = result?.[0].image;

  const tracked = (format: string) => () =>
    trackEvent(EVENT.download, {
      format,
      scale: format === "png-1x" ? "1x" : `${k}x`,
      look,
      frames: String(art?.length ?? 0),
      width: String(w),
      height: String(h),
    });

  const found = !art
    ? null
    : `${enlarged > 1 ? `Already enlarged ${enlarged}×, so it starts from the true` : "From"} ${w} × ${h} px${
        animated ? `, ${art.length} frames` : ""
      }.`;

  return (
    <div className={`px-studio${ready ? "" : " empty"}`}>
      <div className={`px-stage${files.over ? " over" : ""}`} {...files.dropProps}>
        {files.input}
        {art ? (
          <BeforeAfter
            before={art[0].image}
            after={result?.[0].image ?? null}
            tags={["Normal resize", "Upscaled"]}
            label="Compare a normal resize with the upscaled art"
          >
            <button type="button" className="button small" onClick={files.open}>
              New art
            </button>
          </BeforeAfter>
        ) : (
          <div className="px-empty">
            <Sprite art={featureArt.gif} scale={4} label="" />
            <h2>Drop, paste or choose pixel art</h2>
            <p>A PNG or an animated GIF, at any size. It never leaves your computer.</p>
            <div className="row-buttons center">
              <button type="button" className="button primary large" onClick={files.open}>
                Choose pixel art
              </button>
              <button
                type="button"
                className="button large"
                onClick={async () => {
                  const blob = await (await fetch("/explore/char-frog.png")).blob();
                  await load(new File([blob], "frog.png", { type: "image/png" }), "example");
                }}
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
            <Seg<Look>
              label="Edges"
              value={look}
              onChange={setLook}
              options={[
                { id: "crisp", label: "Crisp" },
                { id: "smooth", label: "Smooth" },
              ]}
            />
            <p className="px-hint">
              {look === "crisp"
                ? "Every pixel becomes a square block: the art, exactly, only bigger."
                : "Rounds off diagonal steps with Scale2x and Scale3x, with no new colours."}
            </p>
          </div>

          <div className="px-group">
            <Size factors={ready ? factors : []} value={k} w={w} h={h} onChange={setFactor} />
            {found ? <p className="px-hint">{found}</p> : null}
          </div>
        </div>

        <div className="px-actions">
          {animated ? (
            <SaveButton
              tool={TOOL}
              format="gif"
              label="Download GIF"
              className="button primary"
              file={`${name}-${k}x.gif`}
              make={() => (result ? new Blob([encodeGif(result)], { type: "image/gif" }) : "")}
              onSaved={tracked("gif")}
            />
          ) : (
            <SaveButton
              tool={TOOL}
              format="png"
              label="Download PNG"
              className="button primary"
              file={`${name}-${k}x.png`}
              make={() => (out ? pngBlob(out) : "")}
              onSaved={tracked("png")}
            />
          )}
          <OpenInOpenPixel
            compact
            tool={TOOL}
            file={name}
            problem={art ? openPixelProblem(w, h, art.length) : null}
            make={() =>
              art
                ? imagesToOpenPixel(
                    name,
                    art.map((f) => f.image),
                    art.map((f) => f.delay),
                  )
                : ""
            }
            onSaved={tracked("openpixel")}
          />
          <SaveButton
            tool={TOOL}
            format="png-1x"
            label="Download at 1× (true pixels)"
            className="tool-link"
            file={`${name}-1x.${animated ? "gif" : "png"}`}
            make={() =>
              !art ? "" : animated ? new Blob([encodeGif(art)], { type: "image/gif" }) : pngBlob(art[0].image)
            }
            onSaved={tracked("png-1x")}
          />
        </div>
      </aside>
    </div>
  );
}

/** The scale as a slider over whole numbers, with the size it makes. */
function Size({
  factors,
  value,
  w,
  h,
  onChange,
}: {
  factors: number[];
  value: number;
  w: number;
  h: number;
  onChange: (k: number) => void;
}) {
  const id = useId();
  const i = Math.max(0, factors.indexOf(value));
  return (
    <div className="px-range">
      <span className="px-row">
        <label className="px-label" htmlFor={id}>
          Size
        </label>
        <span className="px-value">{factors.length ? `${value}× · ${w * value} × ${h * value} px` : "–"}</span>
      </span>
      <input
        id={id}
        type="range"
        min={0}
        max={Math.max(0, factors.length - 1)}
        value={i}
        onChange={(e) => onChange(factors[+e.target.value])}
        aria-valuetext={`${value} times, ${w * value} by ${h * value} pixels`}
      />
    </div>
  );
}
