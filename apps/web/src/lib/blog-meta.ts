export const BLOG_CATEGORIES = ["architecture", "engineering", "releases"] as const;
export type BlogCategory = (typeof BLOG_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<BlogCategory, string> = {
  architecture: "Architecture",
  engineering: "Engineering",
  releases: "Releases",
};

export function readingTimeMinutes(body: string | undefined): number {
  if (!body) return 1;
  const words = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#*_`[\]()>-]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

export function pickFeatured<T extends { data: { featured?: boolean } }>(
  posts: readonly T[],
): T | undefined {
  return posts.find((post) => post.data.featured) ?? posts[0];
}
