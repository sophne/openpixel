import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import AppWindow from "@/components/AppWindow";
import DownloadButton, { DownloadNote } from "@/components/DownloadButton";
import Sprite from "@/components/Sprite";
import { Footer, Header, Headline } from "@/components/Chrome";
import { Closing, FeatureTable } from "@/components/CompareBits";
import { featureArt } from "@/lib/feature-art";
import { altBySlug } from "@/lib/alternatives";
import { COMPETITORS, bySlug, type Visual } from "@/lib/compare";
import Link from "next/link";
import { REPO_URL } from "@/lib/github";
import JsonLd from "@/components/JsonLd";
import { breadcrumbJsonLd, pageMeta } from "@/lib/seo";
import editorShot from "../../../../public/editor.png";
import editor3dShot from "../../../../public/editor-3d.png";

export function generateStaticParams() {
  return COMPETITORS.map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const c = bySlug((await params).slug);
  if (!c) return {};
  return pageMeta({
    path: `/compare/${c.slug}`,
    title: `OpenPixel vs ${c.name}: ${c.tagline}`,
    description: c.intro,
    absoluteTitle: true,
  });
}

// Every card picture is drawn in the app's empty-state style (web/scripts/make-feature-art.py), like the home page's.
function CardVisual({ v }: { v: Visual }) {
  switch (v) {
    case "import":
      return <Sprite art={featureArt.import} scale={4} label="A picture dropping into the canvas" />;
    case "palettes":
      return <Sprite art={featureArt.palettes} scale={4} label="A palette of swatches, the selection moving between them" />;
    case "make3d":
      return <Sprite art={featureArt.make3d} scale={4} label="A flat tile rising into a cube" />;
    case "animate":
      return <Sprite art={featureArt.layers} scale={4} label="Three stacked layers, the top one lifting" />;
    case "agent":
      return <Sprite art={featureArt.agent} scale={4} label="An agent's sparkle drawing a heart on a canvas" />;
    case "vox":
      return <Sprite art={featureArt.vox} scale={4} label="A voxel dropping onto a stack of voxels" />;
    case "iso":
      return <Sprite art={featureArt.iso} scale={4} label="An isometric cube floating over its shadow" />;
    case "voxagent":
      return <Sprite art={featureArt.voxagent} scale={4} label="An agent's sparkle building voxels" />;
  }
}

function Buttons() {
  return (
    <div className="cmp-buttons">
      <DownloadButton place="compare" className="cmp-btn primary" />
      <a className="cmp-btn" href={REPO_URL} target="_blank" rel="noopener noreferrer">
        View on GitHub
      </a>
    </div>
  );
}

export default async function CompareDetail({ params }: { params: Promise<{ slug: string }> }) {
  const c = bySlug((await params).slug);
  if (!c) notFound();

  return (
    <>
      <Header />
      <JsonLd
        data={breadcrumbJsonLd([
          ["Compare", "/compare"],
          [`OpenPixel vs ${c.name}`, `/compare/${c.slug}`],
        ])}
      />
      <main className="cmp cmp-page">
        <section className="wrap cmp-hero detail">
          <Image className="cmp-mark" src="/dock/openpixel.png" alt="" width={128} height={128} priority unoptimized />
          <h1 className="cmp-vs">
            OpenPixel <span>vs</span> {c.name}
          </h1>
          <p className="cmp-tagline">{c.tagline}</p>
          <p className="cmp-intro">{c.intro}</p>
          <Buttons />
          <DownloadNote className="cmp-note" free />
          {altBySlug(c.slug) ? (
            <p className="cmp-note">
              <Link href={`/alternatives/${c.slug}`}>Looking for a free {c.name} alternative?</Link>
            </p>
          ) : null}
        </section>

        <div className="wrap cmp-hero-shot">
          <AppWindow
            src={editorShot}
            alt="The OpenPixel editor with a pixel-art scene of a Greek temple ruin"
            title="Temple of Athena"
          />
        </div>

        <section className="block">
          <div className="wrap">
            <Headline lead={`Why choose OpenPixel over ${c.name}?`} rest={c.whySub} />
            <FeatureTable name={c.name} rows={c.rows} />
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead={`${c.bring.title}.`} rest="Pick up where you left off." />
            <p className="lead-text cmp-lead">{c.bring.sub}</p>
            <div className="features">
              {c.bring.cards.map((card) => (
                <article key={card.title} className="card feature">
                  <h3>{card.title}</h3>
                  <div className="feature-art">
                    <CardVisual v={card.visual} />
                  </div>
                  <p>{card.text}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="Choose how you draw." rest="With agents, by hand, or both." />
          </div>
          <div className="wrap media">
            <AppWindow src={editor3dShot} alt="The OpenPixel editor in 3D with a voxel mushroom house" title="Mushroom house" />
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="Watch it happen." rest="See an agent draw it live." />
          </div>
          <div className="wrap media">
            <AppWindow src={editorShot} alt="The OpenPixel editor with a pixel-art sprite an agent drew" title="Temple of Athena" />
          </div>
        </section>

        <Closing title={c.cta.title} place="compare" />
      </main>
      <Footer />
    </>
  );
}
