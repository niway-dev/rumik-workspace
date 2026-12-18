import rss from "@astrojs/rss";
import type { APIContext } from "astro";
import { getPublishedPosts } from "../../lib/blog";
import { SITE_URL } from "../../lib/site";

export async function GET(context: APIContext) {
  const posts = await getPublishedPosts();
  return rss({
    title: "Rumik Blog",
    description:
      "Architecture notes, engineering decisions, and release write-ups from the Rumik workspace.",
    site: context.site ?? SITE_URL,
    items: posts.map((post) => ({
      title: post.data.title,
      description: post.data.description,
      pubDate: post.data.pubDate,
      link: `/blog/${post.id}/`,
      categories: post.data.tags,
    })),
  });
}
