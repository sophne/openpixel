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
    q: "How do I turn a GIF into a sprite sheet?",
    a: "Choose \"GIF or frames → sprite sheet\" and drop your animated GIF on the page. Every frame is laid out in a grid; set the number of columns and the space between frames, then download the sheet as a PNG, with a JSON or Godot file that lists the frames and their timing.",
  },
  {
    q: "How do I turn a sprite sheet into a GIF?",
    a: "Choose \"Sprite sheet → GIF or frames\" and drop the sheet. The tool guesses the frame size (strips are cut into squares; sheets with empty gaps are cut along them), and you can set the frame size, columns and rows, offset and gap yourself. Pick a speed and download an animated GIF.",
  },
  {
    q: "Can I split a sprite sheet into separate PNG files?",
    a: "Yes. After slicing, \"Frames (ZIP)\" downloads every frame as its own PNG, numbered in order, in one ZIP file. Empty cells are skipped unless you turn that off.",
  },
  {
    q: "Does it keep the timing of each GIF frame?",
    a: "Yes. A GIF's frames keep their own delays in the JSON, Godot and .openpixel files, so held poses and quick frames play the way they did in the GIF. Frames made from PNGs play at the speed you choose.",
  },
  {
    q: "Which game engines can use the files?",
    a: "The JSON file uses Aseprite's layout, which Phaser (load.aseprite or load.atlas), PixiJS and many importers for Unity and GameMaker read. The .tres file is a Godot 4 SpriteFrames resource for AnimatedSprite2D. Any engine can slice the PNG by its cell size, which the page shows.",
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
      lead="Sprite sheet maker."
      rest="GIF to sheet, sheet to GIF, and back."
      intro="Pack an animated GIF or PNG frames into a sprite sheet for your game, or cut a sprite sheet into frames and an animated GIF. Frame timing comes along, and the data files load straight into Godot, Phaser and friends."
      steps={[
        { title: "Choose a direction", text: "Make a sheet from a GIF or frames, or split a sheet into frames and a GIF." },
        {
          title: "Set the grid",
          text: "Columns and spacing for a new sheet; frame size, offset and gap for cutting one. The preview plays as you change them.",
        },
        {
          title: "Download for your engine",
          text: "PNG sheet, animated GIF, frames as a ZIP, Aseprite/Phaser JSON, a Godot SpriteFrames file, or open it in OpenPixel.",
        },
      ]}
      features={[
        { title: "GIF in, GIF out", text: "Reads animated GIFs the way browsers show them, and writes looping GIFs with every frame's delay." },
        { title: "Keeps frame timing", text: "Per-frame delays survive the trip into JSON, Godot and .openpixel files, not just one speed for all." },
        { title: "Smart slicing", text: "Strips are cut into squares and gaps between frames are found for you; frame size, rows, offset and gap stay editable." },
        { title: "Engine-ready data", text: "Aseprite-style JSON for Phaser and PixiJS, and a Godot 4 SpriteFrames resource that loads into AnimatedSprite2D." },
        { title: "No jitter", text: "Frames are never trimmed, so every frame keeps its position in the cell." },
        { title: "Keep animating", text: "Open the frames in OpenPixel with onion skin, layers and timing, or hand them to an agent." },
      ]}
      faq={faq}
    >
      <SpriteSheetTool />
    </ToolPage>
  );
}
