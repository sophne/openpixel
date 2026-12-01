"use client";

import Link from "next/link";
import { useState } from "react";
import PixelText from "@/components/PixelText";
import { trackEvent } from "@/lib/consent";
import type { TextPaths } from "@/lib/pixel-font";

/** Colour sets the wall can switch between, the same as the pixel icons' wall. */
const THEMES = [
  { name: "Classic", stroke: "#ffffff", outline: "#000000" },
  { name: "Ember", stroke: "#ff4a1c", outline: "#1a0702" },
  { name: "Gold", stroke: "#ffc425", outline: "#1f1400" },
  { name: "Mint", stroke: "#3ddc84", outline: "#03200f" },
  { name: "Sky", stroke: "#4cc9f0", outline: "#021a24" },
  { name: "Ink", stroke: "#111111", outline: "#f4f4f4" },
];

/** The landing page's sample lines, recoloured live by the swatches above them. Each opens the library. */
export default function FontWall({
  lines,
}: {
  lines: { paths: TextPaths; scale: number; href: string; label: string }[];
}) {
  const [theme, setTheme] = useState(0);
  const t = THEMES[theme];
  return (
    <div className="iw fw" style={{ "--pi-stroke": t.stroke, "--pi-outline": t.outline } as React.CSSProperties}>
      <div className="iw-themes" role="group" aria-label="Font colours">
        {THEMES.map((th, i) => (
          <button
            key={th.name}
            type="button"
            aria-pressed={i === theme}
            onClick={() => {
              if (i !== theme) trackEvent("fonts_theme_change", { theme: th.name.toLowerCase() });
              setTheme(i);
            }}
            style={{ "--sw": th.stroke, "--sw-edge": th.outline } as React.CSSProperties}
          >
            <span className="iw-dot" aria-hidden="true" />
            {th.name}
          </button>
        ))}
      </div>
      <ul className="fw-lines">
        {lines.map((l) => (
          <li key={l.label}>
            <Link href={l.href} aria-label={l.label} data-event="fonts_line_click">
              <PixelText paths={l.paths} scale={l.scale} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
