import type { MetadataRoute } from "next";
import { ALTERNATIVES } from "@/lib/alternatives";
import { COMPETITORS } from "@/lib/compare";
import { collections } from "@/lib/explore";
import { hasIconPage } from "@/lib/pixel-icons";
import { iconRows } from "@/lib/pixel-icons-server";
import { SITE_URL } from "@/lib/seo";
import { TOOLS } from "@/lib/tools/registry";

export default function sitemap(): MetadataRoute.Sitemap {
  const page = (path: string, priority: number, changeFrequency: "weekly" | "monthly" | "yearly") => ({
    url: `${SITE_URL}${path}`,
    changeFrequency,
    priority,
  });
  return [
    page("/", 1, "weekly"),
    page("/downloads", 0.9, "weekly"),
    page("/tools", 0.8, "monthly"),
    ...TOOLS.map((t) => page(`/tools/${t.slug}`, 0.8, "monthly")),
    page("/explore", 0.8, "monthly"),
    page("/icons", 0.8, "monthly"),
    page("/icons/library", 0.7, "monthly"),
    page("/changelog", 0.7, "weekly"),
    page("/compare", 0.7, "monthly"),
    ...ALTERNATIVES.map((a) => page(`/alternatives/${a.slug}`, 0.7, "monthly")),
    page("/faq", 0.6, "monthly"),
    ...COMPETITORS.map((c) => page(`/compare/${c.slug}`, 0.6, "monthly")),
    ...collections.flatMap((c) => c.items).map((i) => page(`/explore/${i.slug}`, 0.5, "yearly")),
    ...[...iconRows().keys()].filter(hasIconPage).map((name) => page(`/icons/${name}`, 0.4, "yearly")),
    page("/legal/terms", 0.2, "yearly"),
    page("/legal/privacy", 0.2, "yearly"),
    page("/legal/licenses", 0.2, "yearly"),
  ];
}
