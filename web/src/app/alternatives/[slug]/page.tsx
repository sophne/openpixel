import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import AppWindow from "@/components/AppWindow";
import DownloadButton, { DownloadNote } from "@/components/DownloadButton";
import JsonLd from "@/components/JsonLd";
import { Footer, Header, Headline } from "@/components/Chrome";
import { Closing, FaqSection, FeatureTable } from "@/components/CompareBits";
import { ToolCards } from "@/components/tools/ToolPage";
import { ALTERNATIVES, altBySlug } from "@/lib/alternatives";
import { bySlug } from "@/lib/compare";
import { articleFaqJsonLd, breadcrumbJsonLd, pageMeta } from "@/lib/seo";
import editorShot from "../../../../public/editor.png";

export function generateStaticParams() {
  return ALTERNATIVES.map((a) => ({ slug: a.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const a = altBySlug((await params).slug);
  if (!a) return {};
  return pageMeta({ path: `/alternatives/${a.slug}`, title: a.title, description: a.description, keywords: a.keywords, absoluteTitle: true });
}

export default async function AlternativePage({ params }: { params: Promise<{ slug: string }> }) {
  const a = altBySlug((await params).slug);
  const c = a ? bySlug(a.slug) : undefined;
  if (!a || !c) notFound();
  const path = `/alternatives/${a.slug}`;

  return (
    <>
      <Header />
      <JsonLd
        data={breadcrumbJsonLd([
          ["Alternatives", "/alternatives"],
          [`${a.name} alternative`, path],
        ])}
      />
      <JsonLd data={articleFaqJsonLd({ path, name: `OpenPixel, the free ${a.name} alternative`, faq: a.faq })} />
      <main className="cmp cmp-page">
        <section className="wrap cmp-hero detail">
          <Image className="cmp-mark" src="/dock/openpixel.png" alt="" width={128} height={128} priority unoptimized />
          <h1 className="cmp-vs">
            OpenPixel,
            <br />
            <span>the free {a.name} alternative</span>
          </h1>
          <p className="cmp-tagline">{a.rest}</p>
          <p className="cmp-intro">{a.intro}</p>
          <div className="cmp-buttons">
            <DownloadButton place={`alternative-${a.slug}`} className="cmp-btn primary" />
            <Link className="cmp-btn" href={`/compare/${a.slug}`}>
              Full comparison
            </Link>
          </div>
          <DownloadNote className="cmp-note" free />
        </section>

        <div className="wrap cmp-hero-shot">
          <AppWindow src={editorShot} alt="The OpenPixel editor with a pixel-art scene of a Greek temple ruin" title="Temple of Athena" />
        </div>

        <section className="block">
          <div className="wrap">
            <Headline lead="Why people switch" rest={`from ${a.name}.`} />
            <div className="quad three">
              {a.why.map((w) => (
                <div key={w.title}>
                  <h3>{w.title}</h3>
                  <p>{w.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead={`OpenPixel and ${a.name},`} rest="feature by feature." />
            <FeatureTable name={a.name} rows={c.rows} />
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead={`Other free ${a.name} alternatives.`} rest="OpenPixel isn't the only option." />
            <ul className="trio alt-others">
              {a.others.map((o) => (
                <li key={o.name} className="card">
                  <h3>{o.name}</h3>
                  <p>{o.text}</p>
                  {o.compare ? <Link href={`/compare/${o.compare}`}>OpenPixel vs {o.name}</Link> : null}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="Free tools for switching." rest="Sprites, sheets and GIFs, in your browser." />
            <div className="cmp-tools">
              <ToolCards />
            </div>
          </div>
        </section>

        <Closing title={c.cta.title} place={`alternative-${a.slug}`} />

        <FaqSection rest={`About switching from ${a.name}.`} faq={a.faq} />
      </main>
      <Footer />
    </>
  );
}
