// @ts-check
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@astrojs/react";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import mermaid from "astro-mermaid";
import { stylexOptions } from "./stylex.options.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Public site for rumik.dev:
// - `/` is the landing page (`src/pages/index.astro`), outside Starlight's routing.
// - `/docs/*` is served by Starlight from `src/content/docs/docs/*`.
// - `/blog/*` is served by Astro pages (`src/pages/blog/*`) from `src/content/blog/*`.
//
// React + StyleX serve the interactive landing islands and `@rumik/web-ui`:
// `@stylexjs/babel-plugin` transforms `stylex.create` calls into class names,
// and `@stylexjs/postcss-plugin` (`postcss.config.mjs`) collects the CSS into
// `src/styles/stylex.css`.
export default defineConfig({
  site: "https://rumik.dev",
  vite: {
    resolve: {
      // `@rumik/web-ui` resolves to `./src/index.ts` under the `development` export condition
      // during `astro dev`, and its internal source files use `@/*` for `packages/web-ui/src/*`.
      alias: {
        "@": path.resolve(__dirname, "../../packages/web-ui/src"),
      },
      dedupe: ["react", "react-dom"],
    },
  },
  integrations: [
    mermaid(),
    react({
      babel: {
        plugins: [["@stylexjs/babel-plugin", stylexOptions]],
      },
    }),
    starlight({
      title: "Rumik",
      description:
        "Local-first, keyboard-first workspace for docs, specs, and issues — built for human and AI agent teams on Convex.",
      disable404Route: true,
      favicon: "/favicon.svg",
      head: [
        {
          tag: "link",
          attrs: { rel: "icon", href: "/favicon-32.png", type: "image/png", sizes: "32x32" },
        },
        { tag: "link", attrs: { rel: "icon", href: "/favicon.ico", sizes: "32x32" } },
        {
          tag: "link",
          attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
        },
      ],
      defaultLocale: "root",
      locales: { root: { label: "English", lang: "en" } },
      lastUpdated: true,
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/niway-dev/rumik-workspace" },
      ],
      customCss: ["./src/styles/docs.css"],
      sidebar: [
        {
          label: "Start here",
          items: [
            { slug: "docs", label: "Overview" },
            { slug: "docs/quickstart", label: "Quick Start" },
          ],
        },
        {
          label: "Core concepts",
          items: [
            { slug: "docs/architecture", label: "Architecture & Scoped Sync" },
            { slug: "docs/docs-bank", label: "Docs Bank & .md Mirror" },
            { slug: "docs/agents", label: "AI Agents, CLI & MCP" },
          ],
        },
        {
          label: "Operations",
          items: [{ slug: "docs/deployment", label: "Deployment & Self-Hosting" }],
        },
      ],
    }),
  ],
});
