import { DEFAULT_STYLE, masks, paths, toSvg } from "@/lib/pixel-icon-render";
import { iconRows } from "@/lib/pixel-icons-server";

/** Every icon as its own SVG file (/icons/svg/heart.svg), made at build time: for image search, links and <img>. */
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return [...iconRows().keys()].map((name) => ({ file: `${name}.svg` }));
}

export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  const name = (await params).file.replace(/\.svg$/, "");
  const row = iconRows().get(name);
  if (!row) return new Response("Not found", { status: 404 });
  const svg = toSvg(paths(masks(row[3])), { ...DEFAULT_STYLE, size: 256 });
  return new Response(svg, {
    headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800" },
  });
}
