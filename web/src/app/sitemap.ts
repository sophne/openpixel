import { execFileSync } from "node:child_process";
import type { MetadataRoute } from "next";
import { AGENT_PAGES, agentHref } from "@/lib/agent-pages";
import { ALTERNATIVES } from "@/lib/alternatives";
import { COMPETITORS } from "@/lib/compare";
import { collections } from "@/lib/explore";
import { latestRelease } from "@/lib/github";
import { hasIconPage } from "@/lib/pixel-icons";
import { iconRows } from "@/lib/pixel-icons-server";
import { SITE_URL } from "@/lib/seo";
import { TOOLS } from "@/lib/tools/registry";

/**
 * When a page's own content last changed: the date of the last commit to the files it is made from. Bing relies on
 * <lastmod> and Google uses it when it proves accurate, so it is left out rather than guessed: in a shallow clone
 * (only the newest commits) every file would look freshly changed, and there git dates are not used at all.
 */
const shallow = (() => {
  try {
    return execFileSync("git", ["rev-parse", "--is-shallow-repository"], { encoding: "utf8" }).trim() !== "false";
  } catch {
    return true;
  }
})();

const seen = new Map<string, Date | undefined>();
function changed(...paths: string[]): Date | undefined {
  if (shallow) return undefined;
  const key = paths.join("|");
  if (!seen.has(key)) {
    try {
      const out = execFileSync("git", ["log", "-1", "--format=%cI", "--", ...paths], { encoding: "utf8" }).trim();
      seen.set(key, out ? new Date(out) : undefined);
    } catch {
      seen.set(key, undefined);
    }
  }
  return seen.get(key);
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Search engines ignore <priority> and <changefreq>; they are kept only as hints for smaller crawlers.
  const page = (
    path: string,
    priority: number,
    changeFrequency: "weekly" | "monthly" | "yearly",
    lastModified?: Date,
  ) => ({
    url: `${SITE_URL}${path}`,
    ...(lastModified ? { lastModified } : {}),
    changeFrequency,
    priority,
  });

  // The changelog and the downloads change with each release.
  const release = await latestRelease();
  const released = release?.date ? new Date(release.date) : undefined;

  const agents = changed("src/lib/agent-pages.ts", "src/components/AgentLanding.tsx", "src/components/AgentBits.tsx");
  const explore = changed("src/lib/explore.ts", "src/app/explore/[slug]");
  const icon = changed("public/icons/pixel-icons.json", "src/app/icons/[name]");
  const compare = changed("src/lib/compare.ts", "src/app/compare/[slug]", "src/components/CompareBits.tsx");
  const alternative = changed(
    "src/lib/alternatives.ts",
    "src/lib/compare.ts",
    "src/app/alternatives/[slug]",
    "src/components/CompareBits.tsx",
  );

  return [
    page("/", 1, "weekly", changed("src/app/page.tsx")),
    page("/downloads", 0.9, "weekly", released ?? changed("src/app/downloads")),
    ...AGENT_PAGES.map((a) => page(agentHref(a), 0.8, "monthly", agents)),
    page("/tools", 0.8, "monthly", changed("src/app/tools/page.tsx", "src/lib/tools/registry.ts")),
    ...TOOLS.map((t) =>
      page(
        `/tools/${t.slug}`,
        0.8,
        "monthly",
        changed(`src/app/tools/${t.slug}`, "src/components/tools", "src/lib/tools"),
      ),
    ),
    page("/explore", 0.8, "monthly", changed("src/app/explore/page.tsx", "src/lib/explore.ts")),
    page("/icons", 0.8, "monthly", changed("src/app/icons/page.tsx", "public/icons/pixel-icons.json")),
    page("/icons/library", 0.7, "monthly", changed("src/app/icons/library", "src/components/IconLibrary.tsx")),
    page("/fonts", 0.8, "monthly", changed("src/app/fonts/page.tsx", "public/fonts/glyphs.json")),
    page("/fonts/library", 0.7, "monthly", changed("src/app/fonts/library", "src/components/FontLibrary.tsx")),
    page("/changelog", 0.7, "weekly", released ?? changed("src/app/changelog")),
    page("/compare", 0.7, "monthly", changed("src/app/compare/page.tsx", "src/lib/compare.ts")),
    page("/alternatives", 0.7, "monthly", changed("src/app/alternatives/page.tsx", "src/lib/alternatives.ts")),
    ...ALTERNATIVES.map((a) => page(`/alternatives/${a.slug}`, 0.7, "monthly", alternative)),
    page("/faq", 0.6, "monthly", changed("src/app/faq", "src/lib/faq.ts")),
    page("/pricing", 0.6, "monthly", changed("src/app/pricing", "src/lib/cloud.ts")),
    page("/cloud", 0.6, "monthly", changed("src/app/cloud", "src/lib/cloud.ts")),
    ...COMPETITORS.map((c) => page(`/compare/${c.slug}`, 0.6, "monthly", compare)),
    ...collections.flatMap((c) => c.items).map((i) => page(`/explore/${i.slug}`, 0.5, "yearly", explore)),
    ...[...iconRows().keys()].filter(hasIconPage).map((name) => page(`/icons/${name}`, 0.4, "yearly", icon)),
    page("/legal/terms", 0.2, "yearly", changed("src/app/legal/terms")),
    page("/legal/privacy", 0.2, "yearly", changed("src/app/legal/privacy")),
    page("/legal/licenses", 0.2, "yearly", changed("src/app/legal/licenses")),
  ];
}
