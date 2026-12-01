import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import JsonLd from "@/components/JsonLd";
import { Footer, Header } from "@/components/Chrome";
import { ALTERNATIVES } from "@/lib/alternatives";
import { bySlug } from "@/lib/compare";
import { breadcrumbJsonLd, pageMeta } from "@/lib/seo";

export const metadata: Metadata = pageMeta({
  path: "/alternatives",
  title: "Free alternatives to Aseprite, Piskel and Pixilart",
  absoluteTitle: true,
  description:
    "Switching pixel art editors? OpenPixel is a free, open-source alternative to Aseprite, Piskel and Pixilart for Mac, Windows and Linux, with 3D voxels and AI agents built in.",
});

export default function Alternatives() {
  return (
    <>
      <Header />
      <JsonLd data={breadcrumbJsonLd([["Alternatives", "/alternatives"]])} />
      <main className="cmp">
        <section className="cmp-hero">
          <Image className="cmp-mark" src="/dock/openpixel.png" alt="" width={128} height={128} priority unoptimized />
          <h1 className="cmp-title">Alternatives</h1>
          <p className="cmp-lede">
            Looking to switch pixel art editors? See what OpenPixel offers in place of the editor you use today, and
            the other free options worth a look.
          </p>
        </section>
        <div className="cmp-cards">
          {ALTERNATIVES.map((a) => {
            const c = bySlug(a.slug);
            return (
              <Link key={a.slug} href={`/alternatives/${a.slug}`} className="cmp-card">
                <div className="cmp-card-logos" aria-hidden="true">
                  {c ? (
                    <Image
                      className={c.pixelLogo ? "pixel" : undefined}
                      src={c.logo}
                      alt=""
                      width={128}
                      height={128}
                      unoptimized
                    />
                  ) : null}
                  <span>to</span>
                  <Image className="us" src="/dock/openpixel.png" alt="" width={128} height={128} unoptimized />
                </div>
                <h3>Free {a.name} alternative</h3>
                <p>{a.rest}</p>
              </Link>
            );
          })}
        </div>
      </main>
      <Footer />
    </>
  );
}
