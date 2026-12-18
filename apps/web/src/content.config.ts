import { defineCollection, z } from "astro:content";
import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import { glob } from "astro/loaders";
import { BLOG_CATEGORIES } from "./lib/blog-meta";

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema(),
  }),
  // Blog posts live outside Starlight's `docs/` collection so they get no docs sidebar/chrome.
  // `draft` defaults to true so work-in-progress posts stay hidden in production until opted in.
  blog: defineCollection({
    loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/blog" }),
    schema: z.object({
      title: z.string(),
      description: z.string(),
      pubDate: z.coerce.date(),
      updatedDate: z.coerce.date().optional(),
      category: z.enum(BLOG_CATEGORIES).default("engineering"),
      tags: z.array(z.string()).default([]),
      version: z.string().optional(),
      series: z.string().optional(),
      seriesOrder: z.number().optional(),
      featured: z.boolean().optional(),
      draft: z.boolean().default(true),
    }),
  }),
};
