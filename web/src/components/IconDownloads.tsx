"use client";

import { useState } from "react";
import { trackEvent } from "@/lib/consent";
import { copyText } from "@/lib/copy";
import { DEFAULT_STYLE, masks, paths, save, toJsx, toOpenPixel, toPngBlob, toSvg } from "@/lib/pixel-icon-render";

const SIZES = [32, 64, 128, 256];

/** Downloads and copies for one icon page, in the set's default colours (the library recolours them). */
export default function IconDownloads({ name, stroke }: { name: string; stroke: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const m = masks(stroke);
  const p = paths(m);
  const done = (what: string) => {
    setCopied(what);
    window.setTimeout(() => setCopied(null), 1400);
  };
  return (
    <div className="icon-dl">
      <div className="tool-saves">
        <button
          type="button"
          className="button primary"
          onClick={() => {
            save(toSvg(p, { ...DEFAULT_STYLE, size: 256 }), `${name}.svg`, "image/svg+xml");
            trackEvent("icon_download", { icon: name, format: "svg", place: "icon-page" });
          }}
        >
          Download SVG
        </button>
        {SIZES.map((s) => (
          <button
            key={s}
            type="button"
            className="button"
            onClick={async () => {
              save(await toPngBlob(m, DEFAULT_STYLE, s), `${name}-${s}.png`);
              trackEvent("icon_download", { icon: name, format: `png-${s}`, place: "icon-page" });
            }}
          >
            PNG {s}
          </button>
        ))}
        <button
          type="button"
          className="button"
          onClick={() => {
            save(toOpenPixel(name, m, DEFAULT_STYLE), `${name}.openpixel`, "application/x-openpixel");
            trackEvent("icon_download", { icon: name, format: "openpixel", place: "icon-page" });
          }}
        >
          .openpixel
        </button>
      </div>
      <div className="tool-saves">
        <button
          type="button"
          className="button small"
          onClick={async () => {
            if (await copyText(toSvg(p, { ...DEFAULT_STYLE, size: 64 }))) done("svg");
            trackEvent("icon_copy", { icon: name, format: "svg", place: "icon-page" });
          }}
        >
          {copied === "svg" ? "Copied" : "Copy SVG"}
        </button>
        <button
          type="button"
          className="button small"
          onClick={async () => {
            if (await copyText(toJsx(name, p, { ...DEFAULT_STYLE, size: 64 }))) done("jsx");
            trackEvent("icon_copy", { icon: name, format: "jsx", place: "icon-page" });
          }}
        >
          {copied === "jsx" ? "Copied" : "Copy JSX"}
        </button>
      </div>
    </div>
  );
}
