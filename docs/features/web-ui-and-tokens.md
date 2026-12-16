---
title: Web UI and design tokens
description: StyleX-only web styling, the vendored shadcn-cssinjs component library and the token package that feeds web and desktop
lastVerified: 2026-12-16
paths:
  - packages/web-ui
  - packages/tokens
  - apps/fullstack-fn-and-convex/postcss.config.cjs
  - apps/fullstack-fn-and-convex/stylex.options.cjs
  - apps/fullstack-fn-and-convex/src/index.css
  - apps/desktop-tauri/src/assets/base.css
---

## What it does

Gives the web app one styling system (StyleX, no Tailwind), a library of ready components, and the colors, spacing and type they use, in the v5 obsidian (dark) and paper (light) themes. The desktop renders the same StyleX components for its product screens; its template screens still use CSS Modules over the desktop token sheet until the starter is removed.

## How it works

- `packages/web-ui` holds the components, vendored from the shadcn-cssinjs registry (shadcn/ui ported to StyleX on Base UI) in `src/components/ui`, the Rumik shell components in `src/components/rumik` (`AppShell`, `RumikSidebar`, `SidebarItem`, `TeamMark`, `PageHeader`, `SyncStatus`), the docs components in `src/components/rumik/docs` (`DocsExplorerSidebar`, `DocsHeaderBar`, `DocPropertiesStrip`, `DocInspectorDrawer`, `DocSharePopover`, `KnowledgeBankTable`, `DocSearchDialog`, `IssueSpecDocPicker`, `DocsPageEditor`, `BlockControls`, `EditorSuggestionPopup`; presentational, each app wires the data, see [docs-bank](docs-bank.md#docs-workspace-ui-layer-72)) and the issue parts (`IssueCard`, `IssueRow`, `StatusGlyph`, `PriorityIcon`, `Chip`, `Avatar`, `DraftBadge`, `DescriptionEditorView`), plus `MarkdownContent`. The description editor view depends on `@tiptap/react` and `@rumik/markdown`, which the library build leaves external so an app and web-ui share one Tiptap. Its `styles.css` imports the shadcn variables from `@rumik/tokens/css/theme.css`, loads Inter and JetBrains Mono (`@fontsource-variable`), keeps its base rules inside `@layer reset`, and scopes the Docs page typography/scroll rules under `[data-presentation="page"]`.
- `packages/tokens` ships two things for the web: the v5 StyleX tokens (`stylex/v5.stylex.ts`: `v5` obsidian values by default, theme overrides such as `paperTheme` and `pitchTheme`, accent overrides such as `copperDark`) and `css/theme.css`, the shadcn variables carrying v5 values (dark is the `.dark` class, obsidian; `:root` is paper). `stylex/tokens.stylex.ts` keeps the spacing, type and radius tokens. Both are hand-kept equal; `src/theme.test.ts` checks that `theme.css` defines every variable the components read and pins the values, and `src/v5.test.ts` checks the v5 keys and themes.
- A TS generator (`src/generate.ts`, run with `bun run generate`) writes two committed stylesheets from `src/base.ts` and `src/themes/{light,dark}.ts`: `css/tokens.desktop.css` (unprefixed, imported by the desktop app) and `css/tokens.css` (`--mt-*`, imported by nothing). A drift test fails when the committed files differ from the generator.
- StyleX options live in one object, `packages/web-ui/stylex.options.cjs`; the app's `stylex.options.cjs` spreads it and changes only the resolution root and the `@/*` alias. Babel, PostCSS and Vitest all read that object.
- The app's PostCSS plugin scans StyleX sources by an `include` list and writes atomic CSS where a stylesheet says `@stylex;`, using CSS layers.
- `@rumik/web-ui` exports point to `dist/`, which is not committed: build packages (`bun run build --filter='@rumik/*'`) before type-checking the app, and rebuild after editing a component.

## Decisions

- **StyleX only, Tailwind removed in one step:** one styling system and one token set, with no product screens to protect during a move. _Rejected:_ keeping Tailwind with shadcn/ui (two systems, styles written twice); converting components to StyleX by hand (repeats on every shadcn addition); a transition period. _Reopen when:_ the registry is abandoned or changes license, StyleX drops `defineConsts` or CSS layers through PostCSS, or a project needs Tailwind-only tooling.
- **v5 values behind the standard shadcn variable names:** registry components match v5 screens unedited. v5-named StyleX tokens cover the shell components; spacing, type and radius tokens cover app screens. _Rejected:_ keeping Niway purple for registry components next to v5 components (two palettes on one page); renaming the variables inside each component (every `add` would need edits). _Reopen when:_ a registry component needs a color that has no v5 token.
- **Components are vendored and owned:** the registry's MIT license is kept in `packages/web-ui/src/components/ui/LICENSE` and shipped. Local fixes (Alert icon detection, sidebar collapse, focus rings, typed `style` props) already diverge from upstream. If the registry stops being maintained, only the `add` shortcut is lost. _Rejected:_ consuming components as an upstream dependency (local fixes could not live there). _Reopen when:_ the fixes are accepted upstream.
- **Desktop renders `@rumik/web-ui` through StyleX:** one component set for both apps, so a v5 screen is built once. Each app compiles StyleX itself with the same options and globs (`stylex.options.cjs`, `postcss.config.cjs`, plus a `babel.config.cjs` for the PostCSS scan). The desktop's `base.css` sits in `@layer reset`, so the settings CSS Modules still win over it. _Rejected:_ rebuilding the v5 components in CSS Modules (two copies that drift); a shared desktop UI package (one consumer). _Reopen when:_ the desktop needs a component the web must not ship, or StyleX's build breaks in the Tauri webview targets (`safari13`, `chrome105`).
- **Shared editor with a dedicated Docs `page` presentation:** `DescriptionEditorView` defaults to `"field"` (keeping border, radius, inset padding and focus styling for issue descriptions) and accepts `presentation="page"` through `DocsPageEditor` to remove the body frame and desktop `:focus-visible` outline via StyleX cascade layers while drawing no accent bar around the active block (hover or focus reveals only the `+` and drag handle controls and the caret; a system-color `Highlight` cue appears only under `forced-colors: active`) and keeping `user-select: text` / `data-selectable` so desktop readers can select text. _Rejected:_ a global outline reset in `base.css` (harms other controls and issue fields) or a separate Docs editor implementation (duplicates save, collaboration and schema wiring). _Reopen when:_ another product surface needs the continuous page presentation.

## Gotchas

- **Every app's PostCSS `include` must cover web-ui:** the globs for `web-ui/src/components/**/*.tsx`, `web-ui/src/lib/**/*.stylex.ts` and `tokens/stylex/*.stylex.ts`. Drop the `lib` glob and the `defineConsts` the components read are never compiled; buttons and inputs render unstyled while build, types and tests stay green. A new web app copies these globs.
- **Global CSS goes inside `@layer`:** StyleX writes into layers and unlayered CSS beats every layer. Put base rules in the `reset` layer of `packages/web-ui/src/styles.css`. The app's own `src/index.css:7-18` still has unlayered `*` and `body` rules.
- **Do not re-run `shadcn add` over an existing component:** it overwrites the local fixes. Add new ones with `bunx shadcn@latest add https://shadcn-cssinjs.com/r/<name>.json` and diff first.
- **Reset a `<button>`'s fill with `backgroundColor: "transparent"`, not `background: "none"`:** the shorthand did not clear the browser's grey button fill (the issue cards showed light text on a white block) while build, type-check and tests stayed green. Look at a new button-based component in a browser before calling it done.
- **StyleX has no descendant selectors:** set icon sizes inside Alert, Empty and similar components at the call site.
- **Two disconnected palettes:** web uses v5 from `stylex/v5.stylex.ts` and `css/theme.css`; desktop keeps a grayscale `oklch` palette from `src/themes/*` via `tokens.desktop.css` until the desktop app adopts v5. The comment at `apps/desktop-tauri/src/assets/base.css:2-3` wrongly calls the latter the source shared with the web apps. Editing `src/themes/*` does not change the web.
- **`css/tokens.css` and the `--mt-*` exports (`@rumik/tokens/css`, `@rumik/tokens`) are unwired:** `packages/tokens/README.md` says so; nothing imports them. The `@rumik/tokens/css/desktop` sheet from the same generator is wired, into the desktop app only.
- **Rebranding the web means editing two files and keeping them equal:** `stylex/v5.stylex.ts` and `css/theme.css`, then updating the values `src/theme.test.ts` pins for the shadcn tokens; `src/v5.test.ts` pins only the key set, so it changes when a key is added or removed.
- See [desktop-tauri](desktop-tauri.md) for the desktop consumer.
