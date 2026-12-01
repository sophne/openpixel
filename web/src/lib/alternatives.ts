// "Free [editor] alternative" pages: for people looking to switch, with an honest answer first. Facts about the
// other editors come from lib/compare.ts (checked in CHECKED there); keep both in step.

import type { Faq } from "@/lib/faq";

export type Alternative = {
  /** The competitor's slug in lib/compare.ts. */
  slug: string;
  name: string;
  /** The search title and description. */
  title: string;
  description: string;
  keywords: string[];
  lead: string;
  rest: string;
  /** The short answer at the top of the page: why people look, and what OpenPixel offers. */
  answer: string;
  /** Why people look for an alternative, fairly put. */
  why: { title: string; text: string }[];
  /** Other free options worth knowing about, with a compare page when there is one. */
  others: { name: string; text: string; compare?: string }[];
  faq: Faq[];
};

export const ALTERNATIVES: Alternative[] = [
  {
    slug: "aseprite",
    name: "Aseprite",
    title: "Free Aseprite alternative for Mac, Windows and Linux · OpenPixel",
    description:
      "Looking for a free Aseprite alternative? OpenPixel is a free, open-source pixel art editor for Mac, Windows and Linux with layers, frames, onion skin, sprite sheets, 3D voxels and a built-in MCP server for AI agents.",
    keywords: ["free aseprite alternative", "aseprite free", "aseprite alternative", "free pixel art software", "aseprite alternative mac", "aseprite alternative linux"],
    lead: "The free Aseprite alternative.",
    rest: "Open source, for Mac, Windows and Linux.",
    answer:
      "Aseprite is an excellent sprite editor, but it is paid unless you compile it from source yourself. OpenPixel is free and open source (MIT) with no catch: download it for Mac, Windows or Linux and draw sprites with layers, frames, onion skin and palettes, export PNGs, GIFs and sprite sheets, and go further with 3D voxel models and AI agents that draw with you.",
    why: [
      { title: "It costs nothing", text: "No purchase, no subscription, no compiling. Download the app and start drawing." },
      { title: "Open source for real", text: "OpenPixel is MIT licensed. Aseprite's source is available under its own EULA, which limits sharing builds." },
      { title: "Things Aseprite doesn't do", text: "Real 3D voxel models, Make 3D for any sprite, MagicaVoxel .vox and OBJ export, and a built-in MCP server." },
    ],
    others: [
      { name: "LibreSprite", text: "Continues the last open-source (GPL) version of Aseprite. Familiar if you know Aseprite.", compare: "libresprite" },
      { name: "Pixelorama", text: "A free, MIT-licensed editor made with Godot, also in the browser.", compare: "pixelorama" },
      { name: "Piskel", text: "A simple free sprite editor in the browser, good for quick animations.", compare: "piskel" },
    ],
    faq: [
      {
        q: "Is there a free version of Aseprite?",
        a: "Aseprite is sold as a paid app. Its source code is available, so you can compile it yourself for free, but builds can't be shared. If you want a free editor you can simply download, OpenPixel is free and open source for Mac, Windows and Linux, and LibreSprite continues Aseprite's last open-source version.",
      },
      {
        q: "Can OpenPixel open .aseprite files?",
        a: "Not directly. Export your sprites from Aseprite as PNGs or sprite sheets and import them into OpenPixel; colours snap to your palette. The free sprite sheet tool on this site cuts sheets into frames and keeps their timing.",
        link: { href: "/tools/sprite-sheet", label: "Sprite sheet maker" },
      },
      {
        q: "Does OpenPixel have animation like Aseprite?",
        a: "Yes: layers, frames with their own timing, onion skin, and exports to animated GIF and sprite sheets. Aseprite still has things OpenPixel doesn't, such as tilemaps.",
      },
      {
        q: "Is OpenPixel really free?",
        a: "Yes. It is MIT licensed, with no paid tier, no account and no ads. The source code is on GitHub.",
      },
      {
        q: "Does it run on Linux and Apple silicon Macs?",
        a: "Yes. There are builds for macOS 12 and later (Apple silicon and Intel), Windows 10 and later, and 64-bit Linux as an AppImage or .deb.",
      },
    ],
  },
  {
    slug: "piskel",
    name: "Piskel",
    title: "Piskel alternative: a free desktop pixel art editor · OpenPixel",
    description:
      "Outgrowing Piskel? OpenPixel is a free, open-source desktop pixel art editor for Mac, Windows and Linux with layers, animation, palettes, sprite sheets, 3D voxels and AI agents that draw with you.",
    keywords: ["piskel alternative", "piskel desktop", "free sprite editor", "piskel offline", "free pixel art animation software"],
    lead: "A Piskel alternative.",
    rest: "Free like Piskel, with more room to grow.",
    answer:
      "Piskel is a handy free sprite editor in the browser. When you want a desktop app with your files on your computer, more room for bigger projects, 3D voxel models and AI agents that can draw and review with you, OpenPixel is free and open source for Mac, Windows and Linux.",
    why: [
      { title: "A desktop app", text: "Files live on your computer as plain JSON, and the app works offline on Mac, Windows and Linux." },
      { title: "Animation that scales up", text: "Layers, frames with their own timing, onion skin, and GIF and sprite sheet exports." },
      { title: "Beyond 2D", text: "Turn sprites into 3D voxel models, export MagicaVoxel .vox and OBJ, and let agents help." },
    ],
    others: [
      { name: "Pixilart", text: "A browser editor with a large community and an optional paid plan.", compare: "pixilart" },
      { name: "Pixelorama", text: "A free, MIT-licensed editor for desktop and the browser.", compare: "pixelorama" },
      { name: "LibreSprite", text: "Free and open source, based on the last open-source Aseprite.", compare: "libresprite" },
    ],
    faq: [
      {
        q: "Is there a desktop version of Piskel?",
        a: "Piskel is mainly used in the browser; older desktop builds exist. OpenPixel is a current desktop app for Mac, Windows and Linux, free and open source.",
      },
      {
        q: "Can I bring my Piskel animations into OpenPixel?",
        a: "Yes. Export them from Piskel as a PNG sprite sheet or GIF, cut them into frames with the free sprite sheet tool if you like, and import them. Timing can be set per frame.",
        link: { href: "/tools/sprite-sheet", label: "Sprite sheet maker" },
      },
      {
        q: "Is OpenPixel as easy as Piskel?",
        a: "The basics are the same: pencil, eraser, fill, shapes, frames and onion skin. OpenPixel adds layers, palettes, 3D and agents, which you can ignore until you need them.",
      },
      {
        q: "Does OpenPixel cost anything?",
        a: "No. It is MIT licensed, with no account, no ads and no paid plan.",
      },
    ],
  },
  {
    slug: "pixilart",
    name: "Pixilart",
    title: "Pixilart alternative: free pixel art app with no ads · OpenPixel",
    description:
      "A free Pixilart alternative with no ads, no account and no subscription: OpenPixel is an open-source pixel art editor for Mac, Windows and Linux, with animation, palettes, sprite sheets, 3D voxels and AI agents.",
    keywords: ["pixilart alternative", "pixilart without ads", "free pixel art app", "pixel art software free", "pixel art editor no ads"],
    lead: "A Pixilart alternative.",
    rest: "No ads, no account, no subscription.",
    answer:
      "Pixilart is a friendly browser editor with a big community, with ads unless you pay for Pro. OpenPixel is a free, open-source desktop app for Mac, Windows and Linux: no ads, no account and no subscription, with your files on your own computer, plus 3D voxel models and AI agents that draw with you.",
    why: [
      { title: "No ads, no plan", text: "Everything is free, with no ads to remove and no Pro tier." },
      { title: "Your files, your computer", text: "Art is saved locally in an open JSON format, not in an online account." },
      { title: "More to grow into", text: "Layers, palettes, sprite sheets, 3D voxels and agents that draw and review with you." },
    ],
    others: [
      { name: "Piskel", text: "A free, open-source browser sprite editor.", compare: "piskel" },
      { name: "Pixelorama", text: "A free, MIT-licensed editor for desktop and the browser.", compare: "pixelorama" },
      { name: "Aseprite", text: "A popular paid sprite editor for desktop.", compare: "aseprite" },
    ],
    faq: [
      {
        q: "Is there a pixel art app like Pixilart without ads?",
        a: "Yes. OpenPixel is free and has no ads at all, and no paid plan to remove them. It runs on Mac, Windows and Linux.",
      },
      {
        q: "Can I move my Pixilart drawings to OpenPixel?",
        a: "Download your art from Pixilart as PNGs or GIFs and import them into OpenPixel. The free tools on this site can cut GIFs into frames and fix palettes on the way.",
        link: { href: "/tools", label: "Free pixel art tools" },
      },
      {
        q: "Does OpenPixel have a community gallery like Pixilart?",
        a: "No. OpenPixel is an editor, not a social site: share your art wherever you like. The Explore page shows art made in OpenPixel, free to download.",
        link: { href: "/explore", label: "Explore pixel art" },
      },
      {
        q: "Can I use OpenPixel on my phone?",
        a: "Not yet: OpenPixel is a desktop app for Mac, Windows and Linux. Pixilart works in mobile browsers.",
      },
    ],
  },
];

export const altBySlug = (slug: string) => ALTERNATIVES.find((a) => a.slug === slug);
