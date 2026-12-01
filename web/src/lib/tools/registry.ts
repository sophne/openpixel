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
      "Convert any image or photo to pixel art in your browser, or fix AI-generated and upscaled pixel art: find the real pixel grid, reduce colours to a palette (PICO-8, Game Boy, Lospec). Free, no sign-up, nothing uploaded.",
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
    name: "GIF to sprite sheet converter",
    card: "GIF to sprite sheet and spritesheet to GIF, with Godot, Unity and Phaser data.",
    title: "GIF to sprite sheet converter & sprite sheet maker",
    description:
      "Free GIF to sprite sheet converter and sprite sheet maker. Turn a GIF or frames into a spritesheet, or cut a sheet into a GIF. Godot, Unity, Phaser. No upload.",
    keywords: [
      "gif to sprite sheet",
      "gif to spritesheet",
      "sprite sheet maker",
      "sprite sheet generator",
      "sprite sheet builder",
      "spritesheet to gif",
      "sprite sheet to gif",
      "sprite sheet cutter",
      "sprite sheet slicer",
      "sprite sheet splitter",
      "sprite sheet animator",
      "how to make a sprite sheet",
      "godot sprite sheet",
      "unity sprite sheet",
    ],
    art: "sheets",
  },
  {
    slug: "pixel-art-upscaler",
    name: "Pixel art upscaler",
    card: "Scale pixel art and GIFs up without blur: crisp nearest neighbour, or smooth with Scale2x and Scale3x.",
    title: "Pixel art upscaler: resize pixel art without blur",
    description:
      "Upscale pixel art and animated GIFs without blur, free in your browser: whole-number nearest-neighbour scaling or Scale2x and Scale3x smoothing, big enough for Instagram, X and wallpapers. No upload, no watermark.",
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
