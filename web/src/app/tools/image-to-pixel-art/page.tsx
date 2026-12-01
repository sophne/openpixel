import type { Metadata } from "next";
import PixelConverter from "@/components/tools/PixelConverter";
import ToolPage from "@/components/tools/ToolPage";
import type { Faq } from "@/lib/faq";
import { pageMeta } from "@/lib/seo";
import { toolBySlug } from "@/lib/tools/registry";

const tool = toolBySlug("image-to-pixel-art")!;

export const metadata: Metadata = pageMeta({
  path: `/tools/${tool.slug}`,
  title: tool.title,
  description: tool.description,
  keywords: tool.keywords,
});

const faq: Faq[] = [
  {
    q: "How do I turn a picture into pixel art?",
    a: "Choose or drop a picture, pick how many pixels wide the pixel art should be, and pick a palette: the best colours for the picture, a classic one such as PICO-8 or Game Boy, or your own. The preview updates as you go. Save it as a PNG, an enlarged PNG for sharing, or an .openpixel file to keep drawing in OpenPixel.",
  },
  {
    q: "Can it fix pixel art made by AI image generators?",
    a: "Yes. Generated and upscaled pixel art usually has blurry edges, pixels that drift off the grid and dozens of almost identical colours. Choose \"Fix pixel art\": the tool finds the size of the art's pixels, takes the main colour from the middle of each one, and snaps the result to a clean palette, so each art pixel becomes exactly one pixel.",
  },
  {
    q: "Is my picture uploaded anywhere?",
    a: "No. The converter runs entirely in your browser: your picture is never sent to a server, and it keeps working offline once the page has loaded.",
  },
  {
    q: "Does this tool use AI?",
    a: "No. It is ordinary image processing: averaging, colour reduction in the OKLab colour space and a grid search. The same picture and settings always give the same result.",
  },
  {
    q: "Can I use a Lospec palette?",
    a: "Yes. Choose \"My own colours\", then paste the hex codes of any palette (Lospec lets you copy a palette as HEX) or open a .hex, GIMP .gpl, JASC .pal or palette PNG file.",
  },
  {
    q: "Can I use the result commercially?",
    a: "Yes. The tool doesn't add a watermark or claim any rights: what you make from your own pictures is yours to use, including in commercial games and products. Make sure you have the rights to the picture you start from.",
  },
  {
    q: "How big can the pixel art be?",
    a: "Up to 256 pixels wide in photo mode. Results up to 256×256 open in OpenPixel; PNGs can be enlarged up to 4096 pixels for sharing.",
  },
];

export default function ImageToPixelArtPage() {
  return (
    <ToolPage
      tool={tool}
      lead="Image to pixel art."
      rest="Convert pictures, or fix AI pixel art."
      intro="Turn a photo or drawing into pixel art, or clean up AI and upscaled pixel art onto a true grid."
      features={[
        {
          title: "Finds the real pixel grid",
          text: "AI and upscaled pixel art is read at its true pixel size, even odd sizes like 21.3, so blurred and half pixels disappear.",
        },
        {
          title: "Any palette",
          text: "PICO-8, Game Boy, DawnBringer and Endesga are built in. Paste a Lospec palette or open .hex, .gpl and .pal files.",
        },
        {
          title: "Colours that look right",
          text: "Colours are matched in OKLab, so the nearest palette colour is the one that looks nearest.",
        },
        {
          title: "Ready for games",
          text: "A 1× PNG for your engine, or an .openpixel file to animate it, outline it or turn it into 3D voxels.",
        },
      ]}
      faq={faq}
    >
      <PixelConverter />
    </ToolPage>
  );
}
