import type { TextPaths } from "@/lib/pixel-font";

/**
 * Text in OpenPixel Sans or Serif as inline SVG, shown at a whole-number `scale` so every font pixel stays square.
 * Colours come from the pixel icons' CSS variables (--pi-stroke, --pi-outline), and data-pi-border="off" on a
 * container hides the border.
 */
export default function PixelText({ paths, scale, label }: { paths: TextPaths; scale: number; label?: string }) {
  return (
    <svg
      className="pi pt"
      viewBox={`0 0 ${paths.w} ${paths.h}`}
      width={paths.w * scale}
      height={paths.h * scale}
      shapeRendering="crispEdges"
      style={{ "--w": paths.w, "--h": paths.h } as React.CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {paths.ring ? <path className="pi-outline" d={paths.ring} /> : null}
      <path className="pi-stroke" d={paths.fill} />
    </svg>
  );
}
