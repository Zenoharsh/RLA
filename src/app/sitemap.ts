import type { MetadataRoute } from "next";
import { fetchCategories, fetchPostIndex } from "@/lib/api";
import { ABOUT_LINKS, BRIEF_LINKS, CONTRIBUTE_LINKS, PUBLICATION_LINKS, SITE_URL } from "@/lib/site";

export const revalidate = 3600;
export const maxDuration = 120;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [posts, categories] = await Promise.all([fetchPostIndex(), fetchCategories()]);
  const paths = new Set([
    "",
    ...[...ABOUT_LINKS, ...PUBLICATION_LINKS, ...BRIEF_LINKS, ...CONTRIBUTE_LINKS].map((l) => l.href),
    ...categories.filter((c) => c.count > 0 && c.slug !== "uncategorized").map((c) => `/${c.slug}`),
  ]);
  return [
    ...[...paths].map((path) => ({ url: `${SITE_URL}${path}` })),
    ...posts.map((p) => ({ url: `${SITE_URL}/article/${p.slug}`, lastModified: p.modified })),
  ];
}
