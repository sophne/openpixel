import type { Metadata } from "next";
import SpriteSheetTool from "@/components/tools/SpriteSheetTool";
import ToolPage from "@/components/tools/ToolPage";
import type { Faq } from "@/lib/faq";
import { pageMeta } from "@/lib/seo";
import { toolBySlug } from "@/lib/tools/registry";

const tool = toolBySlug("sprite-sheet")!;

export const metadata: Metadata = pageMeta({
  path: `/tools/${tool.slug}`,
  title: tool.title,
  description: tool.description,
  keywords: tool.keywords,
});

const faq: Faq[] = [
  {
    q: "How do I convert a GIF to a sprite sheet?",
    a: "Drop your animated GIF on the converter. Every frame is laid out in a grid with its own timing; set the columns and the space between frames, then download the sprite sheet as a PNG, with a JSON or Godot file that lists the frames.",
  },
  {
    q: "How do I make a sprite sheet?",
    a: "Draw each frame of the animation at the same size, export them as PNG files (frame-1.png, frame-2.png …) or as one animated GIF, and drop them on this sprite sheet maker: it packs them into one PNG with every frame in its own cell. To draw the frames, OpenPixel is free and has layers, frames and onion skin.",
  },
  {
    q: "How do I turn a spritesheet into a GIF?",
    a: "Drop the sprite sheet on the page. The tool finds the frames for you (strips are cut into squares; sheets with empty gaps are cut along them) and plays the animation in the sidebar. Set the speed, then download the GIF.",
  },
  {
    q: "Can it cut a sprite sheet into separate PNG files?",
    a: 'Yes. It works as a sprite sheet cutter and splitter: drop the sheet, and download "Frames (.zip)" for every frame as its own numbered PNG. Empty cells are left out.',
  },
  {
    q: "Does it keep the timing of each GIF frame?",
    a: "Yes. A GIF's frames keep their own delays in the JSON, Godot and .openpixel files, so held poses and quick frames play the way they did in the GIF. Frames made from PNGs play at the speed you choose.",
  },
  {
    q: "How do I use the sprite sheet in Godot, Unity or Phaser?",
    a: "Godot: put the PNG and the .tres file in the same folder and load the .tres in an AnimatedSprite2D. Unity: import the PNG, set Sprite Mode to Multiple and slice it in the Sprite Editor by the cell size the page shows. Phaser and PixiJS read the JSON, which uses Aseprite's layout (load.aseprite or load.atlas).",
  },
  {
    q: "Are frames trimmed?",
    a: "No. Every frame keeps its full cell, so the character's feet stay in the same place from frame to frame and nothing jitters when the animation plays.",
  },
  {
    q: "Is anything uploaded?",
    a: "No. GIFs are decoded and encoded by the page itself, in your browser. Your files never leave your computer.",
  },
];

export default function SpriteSheetPage() {
  return (
    <ToolPage
      tool={tool}
      lead="GIF to sprite sheet."
      rest="And spritesheet to GIF, free in your browser."
      intro="A sprite sheet maker and cutter: turn an animated GIF or PNG frames into a sprite sheet, or slice a sheet into frames and a GIF, with the timing kept for Godot, Unity and Phaser."
      features={[
        {
          title: "Frame timing kept",
          text: "Every GIF frame keeps its own delay in the sheet's JSON, Godot and .openpixel files, not one speed for all.",
        },
        {
          title: "Smart slicing",
          text: "Strips are cut into squares and gaps between frames are found for you, so a sheet becomes a GIF in one drop.",
        },
        {
          title: "Engine-ready data",
          text: "Aseprite-style JSON for Phaser and PixiJS, and a Godot 4 SpriteFrames file for AnimatedSprite2D.",
        },
        {
          title: "True pixels, no jitter",
          text: "Enlarged GIFs are shrunk back to their real pixels, and frames are never trimmed, so nothing shifts.",
        },
      ]}
      faq={faq}
    >
      <SpriteSheetTool />
    </ToolPage>
  );
}
