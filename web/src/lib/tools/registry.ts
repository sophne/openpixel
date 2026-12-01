// The free tools on openpixel.dev/tools: what each is, for the hub, links between tools and the sitemap.

export type ToolInfo = {
  slug: string;
  /** The tool's name as a heading and link. */
  name: string;
  /** One line for cards. */
  card: string;
  /** The search title (the words people type) and description. */
  title: string;
  description: string;
  keywords: string[];
  /** Pixel-art feature picture key from lib/feature-art. */
  art: "import" | "sheets" | "gif" | "iso" | "palettes";
};

export const TOOLS: ToolInfo[] = [
  {
    slug: "image-to-pixel-art",
    name: "Image to pixel art converter",
    card: "Turn a photo or drawing into pixel art, or clean up AI and upscaled pixel art onto a true pixel grid.",
    title: "Image to pixel art converter: free, no AI, no upload",
    description:
      "Convert any image or photo to pixel art in your browser, or fix AI-generated and upscaled pixel art: find the real pixel grid, reduce colours to a palette (PICO-8, Game Boy, Lospec), remove the background. Free, no sign-up, nothing uploaded.",
    keywords: [
      "image to pixel art",
      "pixel art converter",
      "photo to pixel art",
      "convert image to pixel art",
      "pixelate image",
      "fix ai pixel art",
      "pixel art grid snap",
      "pixel art palette converter",
    ],
    art: "import",
  },
  {
    slug: "sprite-sheet",
    name: "Sprite sheet maker",
    card: "GIF to sprite sheet, sprite sheet to GIF, frames to a sheet and back, with Godot, Phaser and Unity data.",
    title: "Sprite sheet maker: GIF to sprite sheet, sheet to GIF, slicer",
    description:
      "Free sprite sheet generator and cutter in your browser: turn a GIF or PNG frames into a sprite sheet, slice a sheet into frames, or make an animated GIF from a sheet. Keeps every frame's timing. Exports PNG, GIF, JSON (Aseprite, Phaser), Godot SpriteFrames and .openpixel.",
    keywords: [
      "sprite sheet maker",
      "sprite sheet generator",
      "gif to sprite sheet",
      "sprite sheet to gif",
      "sprite sheet cutter",
      "sprite sheet splitter",
      "sprite sheet slicer",
      "godot spriteframes",
    ],
    art: "sheets",
  },
  {
    slug: "pixel-art-upscaler",
    name: "Pixel art upscaler",
    card: "Scale pixel art and GIFs up without blur: nearest neighbour, Scale2x and Scale3x, sized for social media.",
    title: "Pixel art upscaler: resize pixel art without blur",
    description:
      "Upscale pixel art and animated GIFs without blur, free in your browser: whole-number nearest-neighbour scaling, Scale2x and Scale3x smoothing, and sizes for Instagram, X, Bluesky and wallpapers. No upload, no watermark.",
    keywords: [
      "pixel art upscaler",
      "upscale pixel art",
      "resize pixel art without blur",
      "pixel art scaler",
      "scale2x online",
      "nearest neighbor upscale",
      "upscale pixel art gif",
    ],
    art: "gif",
  },
];

export const toolBySlug = (slug: string) => TOOLS.find((t) => t.slug === slug);
