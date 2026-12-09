---
title: Web UI and design tokens
description: StyleX-only web styling, the vendored shadcn-cssinjs component library and the token package that feeds web and desktop
lastVerified: 2026-12-09
paths:
  - packages/web-ui
  - packages/tokens
  - apps/fullstack-fn-and-convex/postcss.config.cjs
  - apps/fullstack-fn-and-convex/stylex.options.cjs
  - apps/fullstack-fn-and-convex/src/index.css
  - apps/desktop-tauri/src/assets/base.css
---

## What it does

Gives the web app one styling system (StyleX, no Tailwind), a library of ready components, and the colors, spacing and type they use, in light and dark. The desktop app does not use StyleX; it styles itself with CSS Modules over a token stylesheet from the same package.

## How it works

- `packages/web-ui` holds the components, vendored from the shadcn-cssinjs registry (shadcn/ui ported to StyleX on Base UI) in `src/components/ui`, plus `MarkdownContent`. Its `styles.css` imports the shadcn variables from `@rumik/tokens/css/theme.css` and keeps its base rules inside `@layer reset`.
- `packages/tokens` ships two things for the web: the Niway StyleX tokens (`stylex/tokens.stylex.ts`, light plus a `darkTheme` override) and `css/theme.css`, the shadcn variables with the same Niway hex values (dark is the `.dark` class). Both are hand-kept equal; `src/theme.test.ts` checks that `theme.css` defines every variable the components read and pins the values.
- A TS generator (`src/generate.ts`, run with `bun run generate`) writes two committed stylesheets from `src/base.ts` and `src/themes/{light,dark}.ts`: `css/tokens.desktop.css` (unprefixed, imported by the desktop app) and `css/tokens.css` (`--mt-*`, imported by nothing). A drift test fails when the committed files differ from the generator.
- StyleX options live in one object, `packages/web-ui/stylex.options.cjs`; the app's `stylex.options.cjs` spreads it and changes only the resolution root and the `@/*` alias. Babel, PostCSS and Vitest all read that object.
- The app's PostCSS plugin scans StyleX sources by an `include` list and writes atomic CSS where a stylesheet says `@stylex;`, using CSS layers.
- `@rumik/web-ui` exports point to `dist/`, which is not committed: build packages (`bun run build --filter='@rumik/*'`) before type-checking the app, and rebuild after editing a component.

## Decisions

- **StyleX only, Tailwind removed in one step:** one styling system and one token set, with no product screens to protect during a move. _Rejected:_ keeping Tailwind with shadcn/ui (two systems, styles written twice); converting components to StyleX by hand (repeats on every shadcn addition); a transition period. _Reopen when:_ the registry is abandoned or changes license, StyleX drops `defineConsts` or CSS layers through PostCSS, or a project needs Tailwind-only tooling.
- **Niway values behind the standard shadcn variable names:** registry components work unedited. Niway-named StyleX tokens cover spacing, type and radius for app screens. _Rejected:_ renaming the variables inside each component (every `add` would need edits). _Reopen when:_ the registry changes its variable names.
- **Components are vendored and owned:** the registry's MIT license is kept in `packages/web-ui/src/components/ui/LICENSE` and shipped. Local fixes (Alert icon detection, sidebar collapse, focus rings, typed `style` props) already diverge from upstream. If the registry stops being maintained, only the `add` shortcut is lost. _Rejected:_ consuming components as an upstream dependency (local fixes could not live there). _Reopen when:_ the fixes are accepted upstream.
- **Desktop uses CSS Modules over the unprefixed token sheet:** no shadcn on the page to collide with. _Rejected:_ a shared desktop UI package with one consumer. _Reopen when:_ a second desktop consumer of the same screens appears.

## Gotchas

- **Every app's PostCSS `include` must cover web-ui:** the globs for `web-ui/src/components/**/*.tsx`, `web-ui/src/lib/**/*.stylex.ts` and `tokens/stylex/*.stylex.ts`. Drop the `lib` glob and the `defineConsts` the components read are never compiled; buttons and inputs render unstyled while build, types and tests stay green. A new web app copies these globs.
- **Global CSS goes inside `@layer`:** StyleX writes into layers and unlayered CSS beats every layer. Put base rules in the `reset` layer of `packages/web-ui/src/styles.css`. The app's own `src/index.css:7-18` still has unlayered `*` and `body` rules.
- **Dark values are a starting point:** derived from Niway's marketing dark scope, not a product dark-mode design.
- **Do not re-run `shadcn add` over an existing component:** it overwrites the local fixes. Add new ones with `bunx shadcn@latest add https://shadcn-cssinjs.com/r/<name>.json` and diff first.
- **StyleX has no descendant selectors:** set icon sizes inside Alert, Empty and similar components at the call site.
- **Two disconnected palettes:** web uses Niway purple (`#6c2bff`) from `stylex/tokens.stylex.ts` and `css/theme.css`; desktop uses a grayscale `oklch` palette from `src/themes/*` via `tokens.desktop.css`. The comment at `apps/desktop-tauri/src/assets/base.css:2-3` wrongly calls the latter the source shared with the web apps. Editing `src/themes/*` does not change the web.
- **`css/tokens.css` and the `--mt-*` exports (`@rumik/tokens/css`, `@rumik/tokens`) are unwired:** `packages/tokens/README.md` says so; nothing imports them. The `@rumik/tokens/css/desktop` sheet from the same generator is wired, into the desktop app only.
- **Rebranding the web means editing two files and keeping them equal:** `stylex/tokens.stylex.ts` and `css/theme.css`, then updating the values pinned by `src/theme.test.ts`.
- See [desktop-tauri](desktop-tauri.md) for the desktop consumer.
