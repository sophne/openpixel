import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import IconDownloads from "@/components/IconDownloads";
import JsonLd from "@/components/JsonLd";
import PixelIcon from "@/components/PixelIcon";
import { Footer, Header } from "@/components/Chrome";
import { masks, paths } from "@/lib/pixel-icon-render";
import { ICON_CATEGORIES, ICON_COUNT, LUCIDE_VERSION, hasIconPage, iconHref } from "@/lib/pixel-icons";
import { iconRows } from "@/lib/pixel-icons-server";
import { breadcrumbJsonLd, imageJsonLd, pageMeta } from "@/lib/seo";

export const dynamicParams = false;

export function generateStaticParams() {
  return [...iconRows().keys()].filter(hasIconPage).map((name) => ({ name }));
}

/** "arrow-big-down" → "Arrow big down". */
const title = (name: string) => {
  const s = name.replace(/-/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  const name = (await params).name;
  const row = iconRows().get(name);
  if (!row) return {};
  const t = title(name);
  const tags = row[2].split(" ").filter(Boolean).slice(0, 6);
  return pageMeta({
    path: `/icons/${name}`,
    title: `${t} pixel icon: free SVG and PNG`,
    description: `Free ${t.toLowerCase()} pixel art icon, 32×32 with a border and drop shadow${tags.length ? ` (${tags.join(", ")})` : ""}. Download SVG, PNG or .openpixel, copy SVG or JSX, or recolour it in the pixel icon library.`,
    keywords: [`${t.toLowerCase()} pixel icon`, `pixel ${t.toLowerCase()} icon`, `${t.toLowerCase()} pixel art`, `8-bit ${t.toLowerCase()} icon`, "pixel icons"],
  });
}

export default async function IconPage({ params }: { params: Promise<{ name: string }> }) {
  const name = (await params).name;
  const rows = iconRows();
  const row = rows.get(name);
  if (!row || !hasIconPage(name)) notFound();
  const [, cats, tags, stroke] = row;
  const p = paths(masks(stroke));
  const t = title(name);
  const categories = cats.map((c) => ICON_CATEGORIES[c]).filter(Boolean);
  // Others from the same categories first, then any sharing a tag word.
  const words = new Set(tags.split(" ").filter(Boolean));
  const related = [...rows.values()]
    .filter((r) => r[0] !== name)
    .map((r) => ({ r, score: r[1].filter((c) => cats.includes(c)).length * 2 + r[2].split(" ").filter((w) => words.has(w)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.r[0].localeCompare(b.r[0]))
    .slice(0, 24)
    .map((x) => ({ name: x.r[0], paths: paths(masks(x.r[3])) }));
  const path = `/icons/${name}`;

  return (
    <>
      <Header />
      <JsonLd
        data={breadcrumbJsonLd([
          ["Pixel Icons", "/icons"],
          [`${t} pixel icon`, path],
        ])}
      />
      <JsonLd
        data={imageJsonLd({
          path,
          name: `${t} pixel icon`,
          description: `${t} as a 32×32 pixel art icon with a 2px stroke, 1px border and drop shadow, from the free OpenPixel Pixel Icons set.`,
          image: `/icons/svg/${name}.svg`,
          license: "/icons/LICENSE.txt",
          keywords: [name.replace(/-/g, " "), ...words].join(", "),
        })}
      />
      <main className="icon-page wrap">
        <nav className="tool-crumbs" aria-label="Breadcrumb">
          <Link href="/icons">Pixel Icons</Link> <span aria-hidden="true">/</span> <Link href="/icons/library">Library</Link>{" "}
          <span aria-hidden="true">/</span> {t}
        </nav>
        <div className="icon-hero">
          <div className="icon-stage">
            <PixelIcon paths={p} size={256} label={`${t} pixel icon`} />
          </div>
          <div className="icon-about">
            <h1 className="headline">
              {t} pixel icon
              <br />
              <span>Free SVG, PNG and .openpixel.</span>
            </h1>
            <p>
              A 32×32 pixel art version of Lucide&apos;s <code>{name}</code> icon, with a 2px stroke, a 1px border and a
              drop shadow. Free for any project under the MIT licence, part of {ICON_COUNT.toLocaleString("en-US")}{" "}
              <Link href="/icons">pixel icons</Link> drawn with OpenPixel.
            </p>
            <IconDownloads name={name} stroke={stroke} />
            <p className="tool-note">
              Want other colours, no border or a different size?{" "}
              <Link href={`/icons/library?icon=${encodeURIComponent(name)}`}>Customize it in the library</Link>.
            </p>
            <div className="icon-sizes" aria-label="The icon at 32, 64 and 128 pixels">
              {[32, 64, 128].map((s) => (
                <figure key={s}>
                  <PixelIcon paths={p} size={s} />
                  <figcaption>{s} px</figcaption>
                </figure>
              ))}
            </div>
            {categories.length || words.size ? (
              <dl className="icon-meta">
                {categories.length ? (
                  <>
                    <dt>Categories</dt>
                    <dd>
                      {categories.map((c, i) => (
                        <span key={c.id}>
                          {i ? ", " : ""}
                          <Link href={`/icons/library?category=${c.id}`}>{c.title}</Link>
                        </span>
                      ))}
                    </dd>
                  </>
                ) : null}
                {words.size ? (
                  <>
                    <dt>Tags</dt>
                    <dd>{[...words].join(", ")}</dd>
                  </>
                ) : null}
                <dt>Based on</dt>
                <dd>
                  <a href={`https://lucide.dev/icons/${name}`} target="_blank" rel="noopener noreferrer">
                    Lucide {LUCIDE_VERSION}
                  </a>
                </dd>
              </dl>
            ) : null}
          </div>
        </div>

        {related.length ? (
          <section className="icon-related">
            <h2 className="tool-h2">Related pixel icons</h2>
            <ul>
              {related.map((r) => (
                <li key={r.name}>
                  <Link href={iconHref(r.name)} title={`${title(r.name)} pixel icon`}>
                    <PixelIcon paths={r.paths} size={64} />
                    <span>{title(r.name)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
      <Footer />
    </>
  );
}
