import { getCollection, type CollectionEntry } from "astro:content";

export type BlogPost = CollectionEntry<"blog">;

/** Drafts are visible in local dev and excluded from production builds. */
export async function getPosts(): Promise<BlogPost[]> {
  const all = await getCollection("blog", ({ data }) =>
    import.meta.env.PROD ? !data.draft : true,
  );
  return all.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
}

/** Published posts only, regardless of environment (e.g. RSS feed). */
export async function getPublishedPosts(): Promise<BlogPost[]> {
  const all = await getCollection("blog", ({ data }) => !data.draft);
  return all.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
}

/** Posts belonging to one series in reading order. */
export function seriesOf(posts: BlogPost[], series: string): BlogPost[] {
  return posts
    .filter((p) => p.data.series === series)
    .sort(
      (a, b) =>
        (a.data.seriesOrder ?? Number.MAX_SAFE_INTEGER) -
          (b.data.seriesOrder ?? Number.MAX_SAFE_INTEGER) ||
        a.data.pubDate.valueOf() - b.data.pubDate.valueOf(),
    );
}

export function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function formatShortDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
