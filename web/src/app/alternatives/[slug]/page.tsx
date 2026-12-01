import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import AppWindow from "@/components/AppWindow";
import DownloadButton, { DownloadNote } from "@/components/DownloadButton";
import JsonLd from "@/components/JsonLd";
import { Footer, Header } from "@/components/Chrome";
import { ToolCards } from "@/components/tools/ToolPage";
import { ALTERNATIVES, altBySlug } from "@/lib/alternatives";
import { CHECKED, bySlug, type Cell } from "@/lib/compare";
import { REPO_URL } from "@/lib/github";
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

function Mark({ cell, us }: { cell: Cell; us?: boolean }) {
  const label = { yes: "Supported", partial: "Limited", no: "Unavailable" }[cell.v];
  return (
    <div className={`cmp-cell${us ? " us" : ""}`}>
      <svg width="20" height="20" viewBox="0 0 20 20" role="img" aria-label={label}>
        {cell.v === "yes" ? <path d="M4.5 10.5l3.5 3.5 7.5-8" /> : cell.v === "partial" ? <path d="M5 10h10" /> : <path d="M6 6l8 8M14 6l-8 8" />}
      </svg>
      {cell.note ? <span>{cell.note}</span> : null}
    </div>
  );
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
          ["Compare", "/compare"],
          [`${a.name} alternative`, path],
        ])}
      />
      <JsonLd data={articleFaqJsonLd({ path, name: `${a.lead} ${a.rest}`, faq: a.faq })} />
      <main className="cmp alt">
        <section className="cmp-hero detail">
          <Image className="cmp-mark" src="/dock/openpixel.png" alt="" width={128} height={128} priority unoptimized />
          <h1 className="cmp-vs">{a.lead}</h1>
          <p className="cmp-tagline">{a.rest}</p>
          <div className="alt-answer">
            <h2>The short answer</h2>
            <p>{a.answer}</p>
          </div>
          <div className="cmp-buttons">
            <DownloadButton place={`alternative-${a.slug}`} className="cmp-btn primary" />
            <Link className="cmp-btn" href={`/compare/${a.slug}`}>
              Full comparison
            </Link>
          </div>
          <DownloadNote className="cmp-note" free />
        </section>

        <div className="cmp-wide">
          <AppWindow src={editorShot} alt="The OpenPixel editor with a pixel-art scene of a Greek temple ruin" title="Temple of Athena" />
        </div>

        <section className="cmp-why">
          <h2 className="cmp-h2">Why people switch from {a.name}</h2>
          <div className="tool-features alt-why">
            {a.why.map((w) => (
              <article key={w.title}>
                <h3>{w.title}</h3>
                <p>{w.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="cmp-why">
          <h2 className="cmp-h2">OpenPixel and {a.name}, feature by feature</h2>
          <p className="cmp-sub">{c.whySub}</p>
          <div className="cmp-table-wrap">
            <table className="cmp-table">
              <caption className="sr-only">OpenPixel and {a.name} feature comparison</caption>
              <thead>
                <tr>
                  <th scope="col">Feature</th>
                  <th scope="col" className="us">
                    <span className="cmp-th-brand">
                      <Image src="/app-icon.svg" alt="" width={20} height={20} />
                      OpenPixel
                    </span>
                  </th>
                  <th scope="col">{a.name}</th>
                </tr>
              </thead>
              <tbody>
                {c.rows.map((r) => (
                  <tr key={r.feature}>
                    <th scope="row">{r.feature}</th>
                    <td className="us">
                      <Mark cell={r.us} us />
                    </td>
                    <td>
                      <Mark cell={r.them} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="cmp-footnote">
            Details about {a.name} come from its own website and store, checked in {CHECKED}. Spotted something out of date?{" "}
            <a href={`${REPO_URL}/issues`} target="_blank" rel="noopener noreferrer">
              Tell us on GitHub
            </a>
            . {a.name} is a trademark of its owner.
          </p>
        </section>

        <section className="cmp-why">
          <h2 className="cmp-h2">Other free {a.name} alternatives</h2>
          <p className="cmp-sub">OpenPixel isn&apos;t the only option. These are worth a look too.</p>
          <ul className="alt-others">
            {a.others.map((o) => (
              <li key={o.name}>
                <h3>{o.name}</h3>
                <p>{o.text}</p>
                {o.compare ? <Link href={`/compare/${o.compare}`}>OpenPixel vs {o.name}</Link> : null}
              </li>
            ))}
          </ul>
        </section>

        <section className="cmp-why" aria-labelledby="alt-faq">
          <h2 className="cmp-h2" id="alt-faq">
            Questions
          </h2>
          <div className="alt-faq">
            {a.faq.map((f) => (
              <details key={f.q} className="faq-item">
                <summary>
                  <h3>{f.q}</h3>
                  <span className="faq-icon" aria-hidden="true" />
                </summary>
                <div className="faq-answer">
                  <p>{f.a}</p>
                  {f.link ? (
                    <p>
                      <Link href={f.link.href}>{f.link.label}</Link>
                    </p>
                  ) : null}
                </div>
              </details>
            ))}
          </div>
        </section>

        <section className="cmp-why">
          <h2 className="cmp-h2">Free tools for switching</h2>
          <p className="cmp-sub">Move sprites, sheets and GIFs between editors, in your browser.</p>
          <div className="alt-tools">
            <ToolCards />
          </div>
        </section>

        <section className="cmp-cta">
          <Image className="cmp-cta-mark" src="/app-icon.svg" alt="" width={380} height={380} />
          <h2>{c.cta.title}</h2>
          <p className="cmp-sub">{c.cta.sub}</p>
          <div className="cmp-buttons">
            <DownloadButton place={`alternative-${a.slug}`} className="cmp-btn primary" />
            <a className="cmp-btn" href={REPO_URL} target="_blank" rel="noopener noreferrer">
              View on GitHub
            </a>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
