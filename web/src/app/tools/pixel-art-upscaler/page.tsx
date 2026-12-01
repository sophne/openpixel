import type { Metadata } from "next";
import PixelUpscaler from "@/components/tools/PixelUpscaler";
import ToolPage from "@/components/tools/ToolPage";
import type { Faq } from "@/lib/faq";
import { pageMeta } from "@/lib/seo";
import { toolBySlug } from "@/lib/tools/registry";

const tool = toolBySlug("pixel-art-upscaler")!;

export const metadata: Metadata = pageMeta({
  path: `/tools/${tool.slug}`,
  title: tool.title,
  description: tool.description,
  keywords: tool.keywords,
});

const faq: Faq[] = [
  {
    q: "Why does my pixel art look blurry when I make it bigger?",
    a: "Most image editors and websites resize with smoothing (bilinear or bicubic), which blends neighbouring pixels into soft gradients. Pixel art needs nearest-neighbour scaling by a whole number, so each pixel becomes a clean square block. That is what this tool does.",
  },
  {
    q: "What is the difference between nearest neighbour, Scale2x and Scale3x?",
    a: "Nearest neighbour turns every pixel into a square block: the art, exactly, only bigger. Scale2x (also called AdvMAME2x or EPX) and Scale3x look at each pixel's neighbours and round off diagonal steps, which gives smoother curves without adding colours. They work in steps of 2 and 3; larger sizes are finished with nearest neighbour.",
  },
  {
    q: "Why only whole-number scales like 2×, 3× or 4×?",
    a: "At 2.5× some art pixels would become two screen pixels wide and others three, so lines look uneven. Whole numbers keep every pixel the same size. To fill a canvas such as 1080 × 1080, the tool scales by the largest whole number that fits and centres the art.",
  },
  {
    q: "How do I post pixel art on Instagram, X or Bluesky without blur?",
    a: "Upload it already enlarged to about the size the site shows, scaled by a whole number. Use \"For a site\", pick the canvas, choose a background colour (some sites turn transparency black or white) and post the PNG as it is.",
  },
  {
    q: "Can it upscale animated GIFs?",
    a: "Yes. Every frame is scaled the same way and the GIF keeps each frame's own timing. Animated results go up to 2048 pixels on a side.",
  },
  {
    q: "My art is already enlarged. Can I get the original size back?",
    a: "Yes. If a picture is made of equal square blocks (a sprite exported at 4× or 16×, say), the tool finds the scale and works from the true pixels. \"PNG at 1×\" downloads the art at one pixel per art pixel.",
  },
  {
    q: "Is it free, and are my files uploaded?",
    a: "It is free with no sign-up and no watermark, and it runs entirely in your browser: your files are never uploaded.",
  },
];

export default function PixelArtUpscalerPage() {
  return (
    <ToolPage
      tool={tool}
      lead="Pixel art upscaler."
      rest="Bigger, without the blur."
      intro="Enlarge pixel art and animated GIFs with hard edges, at whole-number scales so every pixel stays square. Smooth the steps with Scale2x or Scale3x, or size it for Instagram, X, Bluesky and wallpapers."
      steps={[
        { title: "Add your art", text: "A PNG or an animated GIF. Art that is already enlarged is found and read at its true size." },
        { title: "Pick a method and size", text: "Crisp nearest neighbour or smooth Scale2x/3x, by a factor or to fit a canvas for a site." },
        { title: "Download", text: "A PNG or animated GIF ready to post, the art at 1×, or open it in OpenPixel." },
      ]}
      features={[
        { title: "No blur, ever", text: "Nearest-neighbour scaling by whole numbers keeps every pixel a crisp, equal square." },
        { title: "Scale2x and Scale3x", text: "Classic pixel-art smoothing that rounds diagonal steps without inventing new colours." },
        { title: "Sized for sharing", text: "Instagram, X, Bluesky, YouTube, emotes and wallpapers, with a background colour of your choice." },
        { title: "Animated GIFs", text: "Every frame scaled the same way, with each frame's own timing kept." },
        { title: "Finds the true size", text: "Already-enlarged art is detected and scaled from its real pixels, so blocks never come out uneven." },
        { title: "Private", text: "Runs in your browser. No upload, no account, no watermark." },
      ]}
      faq={faq}
    >
      <PixelUpscaler />
    </ToolPage>
  );
}
