import Link from "next/link";
import type { ReactNode } from "react";
import DownloadButton, { DownloadNote } from "@/components/DownloadButton";
import JsonLd from "@/components/JsonLd";
import Sprite from "@/components/Sprite";
import { Footer, Header, Headline } from "@/components/Chrome";
import { FaqSection } from "@/components/CompareBits";
import type { Faq } from "@/lib/faq";
import { featureArt } from "@/lib/feature-art";
import { breadcrumbJsonLd, toolJsonLd } from "@/lib/seo";
import { TOOLS, type ToolInfo } from "@/lib/tools/registry";

/** "Sprite sheet maker" → "sprite sheet maker", but "GIF to…" keeps its capitals. */
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

/** Cards linking to the free tools (all of them, or all but the one on this page). */
export function ToolCards({ except }: { except?: string }) {
  return (
    <div className="tool-cards">
      {TOOLS.filter((t) => t.slug !== except).map((t) => (
        <Link key={t.slug} href={`/tools/${t.slug}`} className="tool-card">
          <div className="tool-card-art">
            <Sprite art={featureArt[t.art]} scale={4} label="" />
          </div>
          <h3>{t.name}</h3>
          <p>{t.card}</p>
        </Link>
      ))}
    </div>
  );
}

/**
 * The frame every free tool page shares: the heading, the tool itself, then what it does, how to use it,
 * questions and answers (also given to search engines), the other tools, and the app.
 */
export default function ToolPage({
  tool,
  lead,
  rest,
  intro,
  steps,
  features,
  faq,
  children,
}: {
  tool: ToolInfo;
  lead: string;
  rest: string;
  intro: string;
  /** How to use it, when the tool needs explaining. */
  steps?: { title: string; text: string }[];
  features: { title: string; text: string }[];
  faq: Faq[];
  children: ReactNode;
}) {
  const path = `/tools/${tool.slug}`;
  return (
    <>
      <Header />
      <JsonLd
        data={breadcrumbJsonLd([
          ["Free tools", "/tools"],
          [tool.name, path],
        ])}
      />
      <JsonLd data={toolJsonLd({ path, name: tool.name, description: tool.description, faq })} />
      <main className="tool-page">
        <section className="page-head wrap">
          <nav className="tool-crumbs" aria-label="Breadcrumb">
            <Link href="/tools">Free tools</Link> <span aria-hidden="true">/</span> {tool.name}
          </nav>
          <Headline as="h1" lead={lead} rest={rest} />
          <p className="lead-text">{intro}</p>
          <ul className="tool-promises" aria-label="About this tool">
            <li>Free</li>
            <li>Runs in your browser, nothing uploaded</li>
            <li>No sign-up, no watermark</li>
            <li>No generative AI</li>
          </ul>
        </section>

        <section className="wrap tool-app" aria-label={tool.name}>
          {children}
        </section>

        {steps?.length ? (
          <section className="block">
            <div className="wrap">
              <Headline lead="How it works." rest="Three steps, all in your browser." />
              <ol className="quad three tool-steps">
                {steps.map((st, i) => (
                  <li key={st.title}>
                    <h3>
                      <span className="tool-step-n">{i + 1}</span>
                      {st.title}
                    </h3>
                    <p>{st.text}</p>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        ) : null}

        <section className="block">
          <div className="wrap">
            <Headline lead="What it does." rest="Made for pixel art and games." />
            <div className={`quad${features.length % 3 === 0 ? " three" : ""}`}>
              {features.map((f) => (
                <div key={f.title}>
                  <h3>{f.title}</h3>
                  <p>{f.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="More free tools." rest="For sprites, sheets and GIFs." />
            <div className="cmp-tools">
              <ToolCards except={tool.slug} />
            </div>
          </div>
        </section>

        <section className="block closing">
          <div className="wrap center">
            <Headline lead="Keep drawing in OpenPixel." rest="Free, open source, with agents built in." />
            <p className="lead-text">Every tool here saves files the app opens, ready for layers, frames and agents.</p>
            <div className="row-buttons center">
              <DownloadButton place={`tool-${tool.slug}`} className="button primary large" />
              <Link className="button large" href="/tools">
                All free tools
              </Link>
            </div>
            <DownloadNote className="cmp-closing-note" />
          </div>
        </section>

        <FaqSection rest={`About the ${lowerFirst(tool.name)}.`} faq={faq} />
      </main>
      <Footer />
    </>
  );
}
