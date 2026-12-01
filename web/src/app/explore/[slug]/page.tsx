import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import DownloadButton from "@/components/DownloadButton";
import JsonLd from "@/components/JsonLd";
import { Footer, Header } from "@/components/Chrome";
import { collections, type ExploreItem } from "@/lib/explore";
import { REPO_URL } from "@/lib/github";
import { breadcrumbJsonLd, imageJsonLd, pageMeta } from "@/lib/seo";

export const dynamicParams = false;

const ALL = collections.flatMap((c) => c.items);
const find = (slug: string) => ALL.find((i) => i.slug === slug);

export function generateStaticParams() {
  return ALL.map((i) => ({ slug: i.slug }));
}

const FORM = { sprite: "pixel art sprite", animation: "animated pixel art sprite", voxel: "3D voxel model" } as const;
const SINGULAR = { characters: "character", scenes: "scene", assets: "game asset", site: "OpenPixel asset" } as const;

/** The size of the art itself, in art pixels (the picture may be an enlarged export). */
const artSize = (i: ExploreItem) => `${Math.round(i.w / i.scale)} × ${Math.round(i.h / i.scale)}`;

const FILES: { id: keyof ExploreItem["downloads"]; label: (i: ExploreItem) => string }[] = [
  { id: "png", label: (i) => (i.kind === "animation" ? "Sprite sheet (PNG)" : i.kind === "voxel" ? "Sprite (PNG)" : "PNG picture") },
  { id: "gif", label: (i) => (i.kind === "voxel" ? "Turntable (GIF)" : "Animated GIF") },
  { id: "vox", label: () => "MagicaVoxel .vox" },
  { id: "html", label: () => "HTML page (SVG)" },
];

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const item = find((await params).slug);
  if (!item) return {};
  return pageMeta({
    path: `/explore/${item.slug}`,
    title: `${item.title} pixel art: free ${FORM[item.kind]}`,
    description: `A free ${item.title.toLowerCase()} ${FORM[item.kind]} (${item.keywords}). Download it as ${Object.keys(item.downloads)
      .map((f) => (f === "vox" ? ".vox" : f.toUpperCase()))
      .join(", ")}. Drawn in OpenPixel, the free pixel art and voxel editor.`,
    keywords: [`${item.title.toLowerCase()} pixel art`, `pixel art ${item.title.toLowerCase()}`, `${item.title.toLowerCase()} sprite`, FORM[item.kind]],
  });
}

export default async function ExplorePiece({ params }: { params: Promise<{ slug: string }> }) {
  const item = find((await params).slug);
  if (!item) notFound();
  const collection = collections.find((c) => c.id === item.collection)!;
  const more = collection.items.filter((i) => i.slug !== item.slug).slice(0, 8);
  const path = `/explore/${item.slug}`;
  // The largest whole-number zoom that keeps the art inside 480 × 420.
  const pw = item.w / item.scale, ph = item.h / item.scale;
  const k = Math.max(1, Math.floor(Math.min(480 / pw, 420 / ph)));
  const width = Math.round(pw * k), height = Math.round(ph * k);

  return (
    <>
      <Header />
      <JsonLd
        data={breadcrumbJsonLd([
          ["Explore", "/explore"],
          [item.title, path],
        ])}
      />
      <JsonLd
        data={imageJsonLd({
          path,
          name: `${item.title} pixel art`,
          description: `${item.title}: a ${FORM[item.kind]}, ${SINGULAR[item.collection]}. ${item.keywords}.`,
          image: item.downloads.png ?? item.src,
          license: `${REPO_URL}/blob/main/LICENSE`,
          keywords: item.keywords,
        })}
      />
      <main className="icon-page wrap x-piece">
        <nav className="tool-crumbs" aria-label="Breadcrumb">
          <Link href="/explore">Explore</Link> <span aria-hidden="true">/</span>{" "}
          <Link href={`/explore#${collection.id}`}>{collection.title}</Link> <span aria-hidden="true">/</span> {item.title}
        </nav>
        <div className="icon-hero">
          <div className="icon-stage x-stage">
            <Image
              className="pixel"
              src={item.src}
              alt={`${item.title}, ${FORM[item.kind]}`}
              width={width}
              height={height}
              unoptimized
              priority
            />
          </div>
          <div className="icon-about">
            <h1 className="headline">
              {item.title} pixel art
              <br />
              <span>A free {FORM[item.kind]}.</span>
            </h1>
            <p>
              {item.title}: {item.keywords}. A {artSize(item)} pixel {SINGULAR[item.collection]}, drawn in OpenPixel by an AI
              agent with the app&apos;s review loop, free to download and use in your games and projects.
            </p>
            <div className="tool-saves">
              {FILES.filter((f) => item.downloads[f.id]).map((f, i) => (
                <a key={f.id} className={`button${i === 0 ? " primary" : ""}`} href={item.downloads[f.id]} download={`${item.slug}.${f.id}`}>
                  {f.label(item)}
                </a>
              ))}
            </div>
            <dl className="icon-meta">
              <dt>Size</dt>
              <dd>{artSize(item)} pixels</dd>
              <dt>Kind</dt>
              <dd>{FORM[item.kind]}</dd>
              <dt>Collection</dt>
              <dd>
                <Link href={`/explore#${collection.id}`}>{collection.title}</Link>
              </dd>
            </dl>
            <p className="tool-note">
              Make it yours: open the PNG in OpenPixel to recolour, animate or turn it into 3D, enlarge it without blur
              with the <Link href="/tools/pixel-art-upscaler">pixel art upscaler</Link>
              {item.kind === "animation" ? (
                <>
                  , or cut the sheet into frames with the <Link href="/tools/sprite-sheet">sprite sheet maker</Link>
                </>
              ) : null}
              .
            </p>
            <div className="row-buttons">
              <DownloadButton place="explore-piece" className="button" />
            </div>
          </div>
        </div>

        {more.length ? (
          <section className="icon-related">
            <h2 className="tool-h2">More {collection.title.toLowerCase()}</h2>
            <ul className="x-more">
              {more.map((m) => {
                const mw = m.w / m.scale, mh = m.h / m.scale;
                const mk = Math.max(1, Math.floor(Math.min(96 / mw, 96 / mh)));
                return (
                  <li key={m.slug}>
                    <Link href={`/explore/${m.slug}`}>
                      <Image className="pixel" src={m.src} alt="" width={Math.round(mw * mk)} height={Math.round(mh * mk)} unoptimized />
                      <span>{m.title}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </main>
      <Footer />
    </>
  );
}
