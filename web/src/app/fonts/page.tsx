import type { Metadata } from "next";
import Link from "next/link";
import DownloadButton from "@/components/DownloadButton";
import FontWall from "@/components/FontWall";
import JsonLd from "@/components/JsonLd";
import PixelText from "@/components/PixelText";
import { Footer, Header, Headline } from "@/components/Chrome";
import type { Faq } from "@/lib/faq";
import { CHAR_SETS, FAMILY_NAME, GRID, characters, setOf, textPaths, type Family } from "@/lib/pixel-font";
import { fonts } from "@/lib/pixel-font-server";
import { articleFaqJsonLd, breadcrumbJsonLd, pageMeta } from "@/lib/seo";

const path = "/fonts";

export const metadata: Metadata = pageMeta({
  path,
  title: "Free pixel fonts: OpenPixel Sans and Serif (TTF)",
  description:
    "Two free pixel fonts traced from Geist: OpenPixel Sans and OpenPixel Serif, on a 32 pixel grid with an optional border. Browse every character, recolour it, and download TTF for Mac, Windows and Linux, SVG or PNG.",
  keywords: [
    "pixel font",
    "free pixel font",
    "pixel art font",
    "8 bit font",
    "pixel font download",
    "pixel text generator",
    "pixel font generator",
    "pixel serif font",
    "bitmap font",
    "geist pixel",
  ],
});

/** "Recolour everything": the same letters in three looks the library can make. */
const LOOKS = [
  { stroke: "#ffffff", outline: "#000000", border: true },
  { stroke: "#ff4a1c", outline: "#1a0702", border: true },
  { stroke: "#ffc425", outline: "#000000", border: false },
];

const FORMATS = [
  ["TTF", "Install on Mac, Windows and Linux"],
  ["WOFF2", "For websites, with @font-face"],
  ["SVG", "Any text or character, sharp at any zoom"],
  ["PNG", "From 32 to 256 pixels, nearest-neighbour"],
  [".openpixel", "Every character a layer, to edit"],
];

const INSTALL = [
  { title: "Mac", text: "Double-click a .ttf file and choose Install Font. Font Book adds it for every app." },
  { title: "Windows", text: "Right-click a .ttf file and choose Install, or Install for all users." },
  {
    title: "Linux",
    text: "Copy the .ttf files to ~/.local/share/fonts and run fc-cache -f. Most desktops also install them on double-click.",
  },
];

const FAQ: Faq[] = [
  {
    q: "Are these pixel fonts free for commercial use?",
    a: "Yes. OpenPixel Sans and OpenPixel Serif are under the SIL Open Font License 1.1, like Geist: use them in games, apps, websites, videos and print, commercial or not, and embed them. The license only rules out selling the fonts on their own and giving a changed version the same name.",
  },
  {
    q: "How are they related to Geist?",
    a: "They are Modified Versions of Geist Sans and Geist Serif by Vercel and basement.studio. Each letter was traced from Geist's outlines onto a 32 pixel grid and cleaned up in OpenPixel. They are not made or endorsed by Vercel, which is why they carry their own names.",
  },
  {
    q: "What size should I use them at?",
    a: "32 px or a whole multiple of it: 64, 96, 128 px. The em is 32 pixels, so at those sizes every font pixel lands on whole screen pixels and stays square and sharp; a capital letter is 23 pixels tall at 32 px. At other sizes they are smoothed like any font.",
  },
  {
    q: "How does the border work in a font?",
    a: "The Border style is a colour font (COLR): each letter is drawn in your text colour over a one-pixel border, black by default. Web browsers show it in colour; desktop apps do when they support colour fonts, and draw letter and border together in one colour when they don't. In the library you can pick any border colour for SVG and PNG.",
  },
  {
    q: "Can I use them in a game?",
    a: "Yes. Import the .ttf into Godot, Unity, GameMaker or Phaser, set the size to 32 (or a multiple), and turn off antialiasing or filtering for the font so the pixels stay hard. For fixed text, the library saves PNG and SVG.",
  },
  {
    q: "How do I use them on a website?",
    a: "Load the .woff2 with @font-face, for example font-family: 'OpenPixel Sans' from /fonts/OpenPixelSans-Regular.woff2, and use font-size: 32px or a multiple. Add -webkit-font-smoothing: none so Macs don't soften the edges.",
  },
];

export default function FontsLanding() {
  const data = fonts();
  const lines = [
    { family: "sans" as Family, text: "OpenPixel Sans", scale: 3 },
    { family: "serif" as Family, text: "OpenPixel Serif", scale: 3 },
    { family: "sans" as Family, text: "The quick brown fox jumps", scale: 2 },
    { family: "serif" as Family, text: "over the lazy dog 0123456789", scale: 2 },
  ].map((l) => ({
    paths: textPaths(data[l.family], l.text),
    scale: l.scale,
    href: `/fonts/library${l.family === "serif" ? "?family=serif" : ""}`,
    label: `${l.text} in ${FAMILY_NAME[l.family]}`,
  }));
  const aa = textPaths(data.sans, "Aa");
  const a1 = textPaths(data.sans, "A");
  const all = characters(data.sans);

  return (
    <>
      <Header />
      <JsonLd data={breadcrumbJsonLd([["Pixel Fonts", path]])} />
      <JsonLd data={articleFaqJsonLd({ path, name: "Free pixel fonts: OpenPixel Sans and Serif", faq: FAQ })} />
      <main className="icons-landing">
        <section className="hero icons-hero">
          <div className="wrap hero-inner">
            <Headline as="h1" lead="Free pixel fonts." rest="OpenPixel Sans and Serif, traced from Geist." />
            <p className="lead-text">
              Two pixel fonts for games, apps and websites, drawn on a 32 pixel grid with an optional one-pixel border.
              Recolour every character, then download the TTF, or copy and save SVG and PNG.
            </p>
            <div className="row-buttons">
              <Link
                className="button primary large"
                href="/fonts/library"
                data-event="fonts_cta_click"
                data-event-location="hero"
              >
                Open the font library
              </Link>
              <a
                className="button large"
                href="/fonts/openpixel-fonts.zip"
                download
                data-event="pixel_font_download"
                data-event-format="zip"
                data-event-location="landing_hero"
              >
                Download both (.zip)
              </a>
            </div>
            <p className="hero-note">Free for any project. SIL Open Font License.</p>
          </div>
          <div className="wrap">
            <FontWall lines={lines} />
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="Made to be changed." rest="Yours in three clicks." />
            <div className="trio">
              <article className="card">
                <h3>Recolour everything</h3>
                <p>The letters and the border each have their own colour, and the border switches off.</p>
                <div className="card-art ic-looks" aria-hidden="true">
                  {LOOKS.map((l, i) => (
                    <div
                      key={i}
                      className="ic-look"
                      data-pi-border={l.border ? undefined : "off"}
                      style={{ "--pi-stroke": l.stroke, "--pi-outline": l.outline } as React.CSSProperties}
                    >
                      <PixelText paths={a1} scale={2} />
                    </div>
                  ))}
                </div>
              </article>
              <article className="card">
                <h3>Sharp at every size</h3>
                <p>Drawn on a 32 pixel grid and scaled by whole numbers, so every pixel stays square.</p>
                <div className="card-art ic-sizes fl-sizes" aria-hidden="true">
                  {[1, 2, 3].map((s) => (
                    <figure key={s}>
                      <PixelText paths={aa} scale={s} />
                      <figcaption>{s * GRID}px</figcaption>
                    </figure>
                  ))}
                </div>
              </article>
              <article className="card">
                <h3>Install or download</h3>
                <p>The fonts for every app, and any text or character as a picture.</p>
                <ul className="card-art ic-formats">
                  {FORMATS.map(([f, what]) => (
                    <li key={f}>
                      <code>{f}</code>
                      <span>{what}</span>
                    </li>
                  ))}
                </ul>
              </article>
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="Two families." rest="A clean sans and a sharp serif." />
            <div className="fl-families">
              {(["sans", "serif"] as Family[]).map((f) => (
                <Link
                  key={f}
                  className="card fl-family-card"
                  href={`/fonts/library${f === "serif" ? "?family=serif" : ""}`}
                  data-event="fonts_family_click"
                  data-event-family={f}
                >
                  <h3>{FAMILY_NAME[f]}</h3>
                  <p>
                    {f === "sans"
                      ? "Traced from Geist Sans: even strokes for UI, HUDs and menus."
                      : "Traced from Geist Serif: high contrast and hairline serifs for titles."}
                  </p>
                  <div className="fl-family-art">
                    <PixelText
                      paths={textPaths(data[f], "Hamburgefonts")}
                      scale={2}
                      label={`Hamburgefonts in ${FAMILY_NAME[f]}`}
                    />
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead={`${all.length} characters.`} rest="From A to Z, ä to ß, and € to “”." />
            <ul className="ic-cats">
              {CHAR_SETS.map((s) => (
                <li key={s.id}>
                  <Link href={`/fonts/library?set=${s.id}`} data-event="fonts_set_click" data-event-set={s.id}>
                    {s.title}
                    <span>{all.filter((c) => setOf(c) === s.id).length}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="block">
          <div className="wrap ic-made">
            <div>
              <Headline lead="Drawn in OpenPixel." rest="Edit them, or draw your own." />
              <p className="lead-text">
                Every character is a layer in an OpenPixel file. Open one in the app, change any pixel, or ask your agent
                to draw the letters you still need.
              </p>
              <div className="row-buttons">
                <DownloadButton place="fonts" className="button primary large" />
                <a
                  className="button large"
                  href="/fonts/OpenPixelSans.openpixel"
                  download
                  data-event="pixel_font_download"
                  data-event-format="openpixel"
                >
                  Sans .openpixel
                </a>
                <a
                  className="button large"
                  href="/fonts/OpenPixelSerif.openpixel"
                  download
                  data-event="pixel_font_download"
                  data-event-format="openpixel"
                >
                  Serif .openpixel
                </a>
              </div>
            </div>
            <div className="ic-zoom fl-zoom" aria-hidden="true">
              <PixelText paths={textPaths(data.serif, "g")} scale={6} />
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="Install them." rest="On Mac, Windows and Linux." />
            <div className="quad three">
              {INSTALL.map((f) => (
                <div key={f.title}>
                  <h3>{f.title}</h3>
                  <p>{f.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="block closing">
          <div className="wrap center">
            <Headline lead="Find your letters." rest="Every character, free." />
            <p className="lead-text">
              Free under the{" "}
              <a href="https://openfontlicense.org" target="_blank" rel="noopener noreferrer">
                SIL Open Font License
              </a>
              , for personal and commercial projects. Traced from{" "}
              <a href="https://vercel.com/font" target="_blank" rel="noopener noreferrer">
                Geist
              </a>{" "}
              by Vercel and basement.studio.
            </p>
            <div className="row-buttons center">
              <Link
                className="button primary large"
                href="/fonts/library"
                data-event="fonts_cta_click"
                data-event-location="closing"
              >
                Open the font library
              </Link>
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap ic-faq">
            <Headline lead="Questions." rest="About the pixel fonts." />
            <div className="ic-faq-list">
              {FAQ.map((f) => (
                <details
                  key={f.q}
                  className="faq-item"
                  data-event="faq_open"
                  data-event-question={f.q}
                  data-event-page="fonts"
                >
                  <summary>
                    <h3>{f.q}</h3>
                    <span className="faq-icon" aria-hidden="true" />
                  </summary>
                  <div className="faq-answer">
                    <p>{f.a}</p>
                  </div>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
