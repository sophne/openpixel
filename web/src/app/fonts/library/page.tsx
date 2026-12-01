import type { Metadata } from "next";
import FontLibrary from "@/components/FontLibrary";
import JsonLd from "@/components/JsonLd";
import { Footer, Header, Headline } from "@/components/Chrome";
import { breadcrumbJsonLd, pageMeta } from "@/lib/seo";

export const metadata: Metadata = pageMeta({
  path: "/fonts/library",
  title: "Pixel font library: every character of OpenPixel Sans and Serif",
  description:
    "Every character of the free pixel fonts OpenPixel Sans and Serif. Type a sample, change the colour, border and size, then copy or download SVG and PNG, or the TTF font.",
  keywords: [
    "pixel font",
    "pixel text generator",
    "pixel font generator",
    "pixel letters",
    "pixel alphabet",
    "8 bit font",
  ],
});

export default function FontLibraryPage() {
  return (
    <>
      <Header />
      <JsonLd
        data={breadcrumbJsonLd([
          ["Pixel Fonts", "/fonts"],
          ["Library", "/fonts/library"],
        ])}
      />
      <main className="icons-library">
        <section className="page-head wrap-wide">
          <Headline as="h1" lead="Pixel font library." rest="Every character, in your colours." />
        </section>
        <FontLibrary />
      </main>
      <Footer />
    </>
  );
}
