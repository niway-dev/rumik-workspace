# ADR-0008: Frontend Stack, Desktop/Mobile Shell, Hybrid Editor, and Runtime SQLite Drivers

- **Status:** accepted by owner — ready for Fable deep-dive & contract detailing (2026-12-08). Amendment pending implementation: the [document truth ADR](0011-convex-holds-document-truth-with-a-file-mirror.md) turns the "future local `.md` folder sync" into a file mirror that feeds private drafts.
- **Decides:** UI framework, styling system, cross-platform desktop/mobile runtime, Markdown/block editor, and SQLite drivers across Web, Desktop/Mobile, and CLI.

## Context

The product ("Rumik" (`rumik-workspace`)) must deliver Linear-grade responsiveness, Obsidian-grade Markdown + frontmatter properties + CSS-variable themeability, and Notion-like clean blocks (without complex relational Notion databases in MVP), while maintaining **one homogeneous UI codebase** across Web, Desktop, and Mobile and avoiding Electron's heavy RAM footprint. Development will be executed largely by Sonnet + Haiku worker agents, so compile-time type safety and strict component/token contracts are critical.

## Decision

1. **Web Framework & Shared App Code:**
   - **React 19 + TanStack Start** (SSR/full-stack for Web deployment) compiled in **SPA mode** for Desktop and Mobile shells, paired with **`@convex-dev/react-query`** and **TanStack Router**.
   - Target: ~95% shared UI, routing, hooks, and domain code between Web, Desktop, and Mobile.
2. **Styling & Component System (Single System, Zero Tailwind Mixing in App):**
   - **StyleX** (`@stylexjs/stylex` + `@stylexjs/unplugin`) as the **sole styling engine** across the app monorepo — zero-runtime atomic CSS, compile-time type safety (AI agents cannot hallucinate CSS classes), and `defineVars` / `createTheme` CSS custom properties enabling **Obsidian-style user themes and visual presets from day 1**.
   - **Base UI (`@base-ui-components/react`)** + owned copy-paste patterns from **`stylexui.dev`** + **TanStack Virtual** for virtualized lists/boards. Any visual inspiration from ObsidianUI is ported directly into StyleX tokens rather than introducing Tailwind into the app.
   - Default cards are calm and uncluttered, with full team/user flexibility to toggle properties via progressive disclosure (`Display` popover).
3. **Desktop & Mobile Packaging:**
   - **Tauri v2** (native Rust shell + OS WebView + OS Keychain + native SQLite via `tauri-plugin-sql`) targeting macOS, Windows, Linux, iOS, and Android.
   - `isTauri()` isolates native bridges (SQLite, keychain, future local `.md` folder sync) while Web runs identically in standard browsers.
   - **GPUI / GPUIX** is explicitly deferred (no mobile support, no web CSS/StyleX/Tiptap DOM compatibility; would require maintaining two separate UIs and writing a rich block editor from scratch). Because `@rumik/core` is UI-agnostic TypeScript, a future native renderer remains theoretically possible years later without touching backend/SDK.
4. **Hybrid Document & Spec Editor (Obsidian × Linear × Notion Light):**
   - **Tiptap (ProseMirror) + Yjs** (Yjs active strictly on open COLD documents, never across 100k structured issues).
   - MVP editor features: fluent Markdown shortcuts, Obsidian-style structured frontmatter Properties block directly below title, `/` slash commands, clean blocks (headings, checklists, callouts, code blocks, `[[KEY]]` issue links), and customizable block/theme styling.
   - Explicitly out of MVP scope: arbitrary Notion-style relational page databases.
5. **Runtime SQLite Drivers & Reylo (CLI Default):**
   - **Web:** `wa-sqlite` + OPFS via `@tanstack/browser-db-sqlite-persistence` (Web Worker + Web Locks/BroadcastChannel; configure `COOP: same-origin` + `COEP: require-corp` in prod when SharedArrayBuffer mode is used, with IndexedDB fallback).
   - **Desktop & Mobile (Tauri v2):** Native Rust **`tauri-plugin-sql`** (`sqlx` + SQLite, `features = ["sqlite"]` in `Cargo.toml`, scoped permissions in `src-tauri/capabilities/`).
   - **CLI & MCP Server (Bun):** Built-in **`bun:sqlite`** paired with **Reylo (`colinhacks/reylo`)** as our **default CLI SQL layer** for compile-time type-safe `.sql` queries (and dedicated FTS5 search modules), with automatic unused-driver pruning in production builds. Bun does not ship inside Web or Tauri production bundles.

## Alternatives Rejected

- **Electron:** High RAM/binary footprint per window (main driver of Notion's memory complaints).
- **GPUI / GPUIX for MVP:** Desktop-only, no mobile, no CSS/StyleX/Tiptap support; 6–12 month detour building a block editor from scratch.
- **Mixing Tailwind + StyleX in the core app:** Dual styling systems create token drift and confuse worker agents.
- **Using Reylo inside Web/Desktop React UI:** Redundant where TanStack DB already provides reactive typed queries; Reylo adds maximum value in raw-SQL CLI (`bun:sqlite`) and FTS5 modules.

## Consequences

- One unified TanStack ecosystem (TanStack Start + Router + Query + Virtual + DB + SQLite Persistence + Offline Transactions) paired with Convex and Tauri v2.
- Strong compile-time guardrails (TypeScript + Zod + StyleX + Reylo in CLI) specifically optimize reliability when Sonnet + Haiku workers execute implementation units.
- Requires Phase 0 verification of TanStack Start SPA routing under Tauri v2 custom protocols (`tauri://` basepath handling) and COOP/COEP headers for Web OPFS.

## Non-goals

- Shipping GPUI desktop renderer or arbitrary Notion-style relational databases in Phases 0–2.

## Reopen Condition

Reopen Tauri v2 Mobile (iOS/Android) only if Phase 2/3 mobile usability testing shows WebView input/editor feel is unacceptable (fallback for mobile only: Expo / React Native reusing `@rumik/core` + `op-sqlite`).
