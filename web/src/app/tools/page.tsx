import type { Metadata } from "next";
import Link from "next/link";
import JsonLd from "@/components/JsonLd";
import { Footer, Header, Headline } from "@/components/Chrome";
import { ToolCards } from "@/components/tools/ToolPage";
import { breadcrumbJsonLd, pageMeta } from "@/lib/seo";

export const metadata: Metadata = pageMeta({
  path: "/tools",
  title: "Free pixel art tools: converter, sprite sheets, upscaler",
  description:
    "Free pixel art tools that run in your browser: convert images to pixel art and fix AI pixel art, make and slice sprite sheets and GIFs, and upscale pixel art without blur. No sign-up, no upload, no watermark.",
  keywords: ["free pixel art tools", "pixel art tools online", "pixel art converter", "sprite sheet maker", "pixel art upscaler"],
});

export default function ToolsHub() {
  return (
    <>
      <Header />
      <JsonLd data={breadcrumbJsonLd([["Free tools", "/tools"]])} />
      <main className="tool-page tool-hub">
        <section className="page-head wrap">
          <Headline as="h1" lead="Free pixel art tools." rest="In your browser. Nothing uploaded." />
          <p className="lead-text">
            Small tools for the jobs that come up between drawing sessions: getting a picture into pixel art, cleaning
            up generated sprites, packing animations for a game engine and sharing your art without blur. Free, with
            no account, no watermark and no generative AI. Every result opens in{" "}
            <Link href="/">OpenPixel</Link>, the free pixel art and voxel editor.
          </p>
          <ToolCards />
        </section>
      </main>
      <Footer />
    </>
  );
}
