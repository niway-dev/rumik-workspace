# 04 — v5 tokens and the app shell

Priority `P1` · Depends on `03` · Branch `feat/v5-tokens-and-shell` · Spec layer 0

## Problem

Each layer must ship a thin web screen built from the v5 components (owner's order for this plan). No v5 component exists, and the web
palette is Niway purple, so every later screen would be built on the wrong tokens.

Verified on `92f921b`:

- `docs/design/v5/README.md:64-153` defines the theme tokens (obsidian default, pitch, paper), the accents (`slate` default, `copper`,
  `jade`, `mono`), radii and type; `:154-175` the sidebar; `:253-286` the components.
- `packages/tokens/stylex/tokens.stylex.ts:12` (`tokens = defineVars`) and `:91` (`darkTheme`); `packages/tokens/css/theme.css` maps
  them onto the shadcn variables, purple `--primary: #6c2bff`.
- `packages/tokens/src/theme.test.ts:61-73` pins the Niway values (`#ffffff`, `#0b0b0d`, `#c62a2f`, `#ff8a8d`, radius `8px`): the test
  at `:61-68` (light/dark, `--destructive` light at `:64`) and the test at `:70-74` (dark `--destructive`, pin at `:73`). `valueOf`
  (`:47-50`) lowercases, so pins are lowercase.
- `packages/tokens/vitest.config.ts` runs the StyleX Babel plugin on `*.stylex.ts`, so tests can import `defineVars` results and check
  their keys (`src/stylex.test.ts:72-88`).
- `packages/web-ui/src/components/ui/` holds the shadcn set; `vitest.config.ts` (:9-13) uses `jsdom`, `src/**/*.test.tsx`, the StyleX Babel plugin (`stylex.babel.ts`) and `src/vitest.setup.ts`, which loads the
  jest-dom matchers; so `rumik.test.tsx` needs no extra setup. `src/index.ts` re-exports each component.
- `apps/fullstack-fn-and-convex/postcss.config.cjs:16-17` already include `web-ui/src/lib/**/*.stylex.ts` and
  `tokens/stylex/*.stylex.ts`, and the components glob covers `web-ui/src/components/**/*.tsx`.
- `docs/features/web-ui-and-tokens.md:30` ("Niway values behind the standard shadcn variable names"), `:38` (dark values), `:41` (two
  palettes) and `:43` (rebranding means two files) record the current palette; `:42` (`css/tokens.css` unwired) is about the desktop
  sheet and stays.
- `packages/web-ui/src/index.ts:19` is `export * from "./components/ui/sidebar"`, whose export list (`ui/sidebar.tsx:753-760`, first
  name `Sidebar` at :754) exports a component named `Sidebar`; a new barrel export of that name would collide.
- `src/routes/__root.tsx` renders `<Header` (:111-115) inside `<div ...styles.shell>` and wraps `<Outlet />` in `<main
{...stylex.props(styles.main)}>` (:116-118); `styles.main` (:67-70) is `paddingTop: "48px"` to clear the fixed header.
  `src/routes/_authenticated.tsx` has only a `beforeLoad`. `src/hooks/use-session.ts:34` exports `useSignOut` (mutation: sign out,
  invalidate, navigate to `/`). `packages/web-ui/src/styles.css:1` is `@import "@rumik/tokens/css/theme.css";`.

## Scope

In scope:

- v5 theme and accent tokens as StyleX variables, with themes for pitch, paper and each accent.
- The shadcn variables in `css/theme.css` take v5 values (paper in `:root`, obsidian in `.dark`).
- Six v5 components in `packages/web-ui/src/components/rumik/`: `AppShell`, `Sidebar`, `SidebarItem`, `TeamMark`, `PageHeader`,
  `SyncStatus`.
- Inter and JetBrains Mono through `@fontsource-variable/*` `5.3.1`.
- The signed-in web shell: sidebar, header, the user's email, sign-out.
- Rewriting the palette decisions in `docs/features/web-ui-and-tokens.md`.

Out of scope:

- `src/themes/light.ts`, `dark.ts`, `css/tokens*.css` (the desktop's sheet; issue 20).
- An Appearance popover that switches theme or accent (default obsidian + slate only).
- Board cards, rows, glyphs, peek (issues 10, 13).

## Design

| Action | Path                                                                                                          | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Create | `packages/tokens/stylex/v5.stylex.ts`                                                                         | `v5` and `v5Accent` var groups and themes (contract)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Modify | `packages/tokens/package.json`                                                                                | Export `"./v5.stylex": "./stylex/v5.stylex.ts"` in `exports` and `publishConfig.exports`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Create | `packages/tokens/src/v5.test.ts`                                                                              | Keys of both groups and every theme exist                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Modify | `packages/tokens/css/theme.css`                                                                               | Values from the mapping table; header comment names v5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Modify | `packages/tokens/src/theme.test.ts`                                                                           | Rename the test at `:61` to `takes light and dark values from v5 paper and obsidian` and pin, lowercase: light `--background` `#f7f6f3`, `--foreground` `#181816`, `--destructive` `#b93a3a` (paper `--danger`, README:96), `--radius` `6px`; dark `--background` `#0a0a09`, `--foreground` `#e6e6e3`. At `:73` change `#ff8a8d` to `#e07a7a` (obsidian `--danger`, README:96) and reword the comment at `:71-72` to say v5 has one danger value per theme                                                                                                                                                                                |
| Create | `packages/web-ui/src/components/rumik/{app-shell,sidebar,sidebar-item,team-mark,page-header,sync-status}.tsx` | Components (contract); each file exports its component under the name in the contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Create | `packages/web-ui/src/components/rumik/rumik.test.tsx`                                                         | Tests below; uses `@testing-library/react` and `jsdom`, already devDependencies in `packages/web-ui/package.json:52,56` (no new test dependency)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Modify | `packages/web-ui/src/index.ts`                                                                                | Add `export { AppShell } from "./components/rumik/app-shell"`, `export { Sidebar as RumikSidebar } from "./components/rumik/sidebar"` (aliased: `export *` at `:19` already exports the shadcn `Sidebar`), and plain re-exports of `SidebarItem`, `TeamMark`, `PageHeader`, `SyncStatus`. Consumers import `RumikSidebar`; later issues that say `Sidebar` mean this component                                                                                                                                                                                                                                                            |
| Modify | `packages/web-ui/package.json`                                                                                | Add `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono` `5.3.1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Modify | `packages/web-ui/src/styles.css`                                                                              | After `:1` add `@import "@fontsource-variable/inter";` and `@import "@fontsource-variable/jetbrains-mono";` (the packages' default CSS entry, families `Inter Variable` and `JetBrains Mono Variable`; `@import` must precede every other rule); in the `reset` layer set `font-family` of `body` to `"Inter Variable", system-ui, sans-serif`                                                                                                                                                                                                                                                                                            |
| Modify | `apps/fullstack-fn-and-convex/src/routes/__root.tsx`                                                          | Keep `<html className="dark">`. Obsidian and slate are the `defineVars` defaults, so they apply with no class on `<body>`; a different theme is `<body {...stylex.props(pitchTheme, copperDark)}>` (themes are `createTheme` results, which `stylex.props` accepts like styles). Remove the `Header` import (:13) and `<Header ... />` (:111-115), the `styles.main` entry (:67-70) with the "Clears the fixed header" comment, and the `useSession()` call 02 added for the header; `<main>` stays without `stylex.props` (it drops `paddingTop: 48px` because the shell has no fixed header); `Outlet`, `Toaster` and the devtools stay |
| Modify | `apps/fullstack-fn-and-convex/src/routes/_authenticated.tsx`                                                  | Keep `beforeLoad`; add `component: AuthenticatedLayout`, a function that calls `useQuery(convexQuery(api.auth.getCurrentUser, {}))` (`convexQuery` from `@convex-dev/react-query`, `useQuery` from `@tanstack/react-query`, `api` from `@rumik/convex-api/convex/_generated/api`, as `src/hooks/use-categories.ts:1-4` does), calls `useSignOut()` from `@/hooks/use-session`, and returns `<AppShell sidebar={<RumikSidebar workspaceName="Rumik" sections={[]} footer={…} />}><Outlet /></AppShell>`. `getCurrentUser` (issue 02) returns the Better Auth user, `{ email, name, … }                                                     | null`. The footer shows `user?.email`(empty while loading) and a`Button`"Sign out" with`onClick={() => signOut.mutate()}` |
| Delete | `apps/fullstack-fn-and-convex/src/components/header.tsx`, `user-menu.tsx`, `src/lib/auth/types.ts`            | Replaced by the shell; after `__root.tsx` and these two files go, nothing imports `AuthSession` (issue 02 kept the type only for them)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Modify | `docs/features/web-ui-and-tokens.md`                                                                          | Rewrite `:30`, `:41`, `:43` in place and delete `:38` (decision below); `:42` stays                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Contract (StyleX; values are the literals of `docs/design/v5/README.md:68-118`):

```ts
// v5.stylex.ts — obsidian is the defineVars default; slate is the v5Accent default
// Each key's value comes from the table below (key: value), for example `side: "#050505"` and
// `line: "rgba(255,255,250,.08)"`; the call below lists the keys only, with `fontUi` and `fontMono`
// written in full.
export const v5 = stylex.defineVars({ side, bg, col, surf, hov, chip, line, line2, ink, ink2, ink3,
  cta, ctaInk, live, pub, pubInk, dline, dbadge, dink, agent, agentBg, urgent, urgentInk, danger,
  sheen, shadow, fontUi: '"Inter Variable", system-ui, sans-serif',
  fontMono: '"JetBrains Mono Variable", ui-monospace, monospace' });
// Same shape in a theme: `{ side: "#000000", line: "rgba(255,255,255,.09)", /* … */ }`.
export const pitchTheme = stylex.createTheme(v5, { /* pitch column */ });
export const paperTheme = stylex.createTheme(v5, { /* paper column */ });
export const v5Accent = stylex.defineVars({ acc: "#6C8EEF", accSoft: "rgba(108,142,239,.14)" }); // slate on dark
// One top-level export per accent theme (StyleX reads exports of a `.stylex.ts` file, so no nested
// object): createTheme(v5Accent, { acc, accSoft }) with the accent table below.
export const copperDark = stylex.createTheme(v5Accent, { /* … */ });
export const jadeDark = stylex.createTheme(v5Accent, { /* … */ });
export const monoDark = stylex.createTheme(v5Accent, { /* … */ });
export const slatePaper = stylex.createTheme(v5Accent, { /* … */ });
export const copperPaper = stylex.createTheme(v5Accent, { /* … */ });
export const jadePaper = stylex.createTheme(v5Accent, { /* … */ });
export const monoPaper = stylex.createTheme(v5Accent, { /* … */ });
```

Values (copy, do not transcribe; source `docs/design/v5/README.md:72-98`, minus `dwash`; `fontUi` and `fontMono` are defined only in the `defineVars` call above; a theme overrides only the color and shadow keys; if StyleX `createTheme` rejects a theme without the font keys, repeat `fontUi` and `fontMono` in every theme as a fallback, and note it in the PR). `v5` holds the obsidian column, `pitchTheme` the pitch column, `paperTheme` the paper column:

| key         | obsidian (default)                    | pitch                                 | paper                            |
| ----------- | ------------------------------------- | ------------------------------------- | -------------------------------- |
| `side`      | `#050505`                             | `#000000`                             | `#F2F1ED`                        |
| `bg`        | `#0A0A09`                             | `#000000`                             | `#F7F6F3`                        |
| `col`       | `#0E0E0D`                             | `#070707`                             | `#EFECE6`                        |
| `surf`      | `#131312`                             | `#0E0E0E`                             | `#FFFFFF`                        |
| `hov`       | `#1C1C1B`                             | `#1B1B1B`                             | `#ECEAE4`                        |
| `chip`      | `#191918`                             | `#161616`                             | `#F6F5F1`                        |
| `line`      | `rgba(255,255,250,.08)`               | `rgba(255,255,255,.09)`               | `rgba(24,24,22,.10)`             |
| `line2`     | `rgba(255,255,250,.16)`               | `rgba(255,255,255,.18)`               | `rgba(24,24,22,.20)`             |
| `ink`       | `#E6E6E3`                             | `#E6E6E3`                             | `#181816`                        |
| `ink2`      | `#A1A19A`                             | `#A1A19A`                             | `#5C5C55`                        |
| `ink3`      | `#85857D`                             | `#85857D`                             | `#6A6A63`                        |
| `cta`       | `#E6E6E3`                             | `#E6E6E3`                             | `#181816`                        |
| `ctaInk`    | `#0A0A09`                             | `#000000`                             | `#F7F6F3`                        |
| `live`      | `#3FB984`                             | `#3FB984`                             | `#1D734E`                        |
| `pub`       | `#3FB984`                             | `#3FB984`                             | `#1D734E`                        |
| `pubInk`    | `#06140D`                             | `#06140D`                             | `#FFFFFF`                        |
| `dline`     | `rgba(217,160,74,.55)`                | `rgba(217,160,74,.55)`                | `rgba(165,105,20,.55)`           |
| `dbadge`    | `rgba(217,160,74,.14)`                | `rgba(217,160,74,.14)`                | `rgba(217,160,74,.16)`           |
| `dink`      | `#E0AE5B`                             | `#E0AE5B`                             | `#8A570C`                        |
| `agent`     | `#56B6C2`                             | `#56B6C2`                             | `#17717D`                        |
| `agentBg`   | `rgba(86,182,194,.12)`                | `rgba(86,182,194,.12)`                | `rgba(23,113,125,.10)`           |
| `urgent`    | `#E57343`                             | `#E57343`                             | `#C84B1F`                        |
| `urgentInk` | `#1B0D06`                             | `#1B0D06`                             | `#FFFFFF`                        |
| `danger`    | `#E07A7A`                             | `#E07A7A`                             | `#B93A3A`                        |
| `sheen`     | `inset 0 1px 0 rgba(255,255,255,.04)` | `inset 0 1px 0 rgba(255,255,255,.05)` | `0 0 transparent`                |
| `shadow`    | `0 18px 48px rgba(0,0,0,.7)`          | `0 18px 48px rgba(0,0,0,.8)`          | `0 18px 48px rgba(24,24,22,.16)` |

Accents (README:108-111): `v5Accent` defaults to slate dark. `acc` and `accSoft` per export:

| export             | `acc`     | `accSoft`               |
| ------------------ | --------- | ----------------------- |
| `v5Accent` default | `#6C8EEF` | `rgba(108,142,239,.14)` |
| `slatePaper`       | `#3B5FC0` | `rgba(59,95,192,.10)`   |
| `copperDark`       | `#D4825A` | `rgba(212,130,90,.14)`  |
| `copperPaper`      | `#A2512A` | `rgba(162,81,42,.10)`   |
| `jadeDark`         | `#3FB984` | `rgba(63,185,132,.14)`  |
| `jadePaper`        | `#1D734E` | `rgba(29,115,78,.10)`   |
| `monoDark`         | `#E6E6E3` | `rgba(230,230,227,.10)` |
| `monoPaper`        | `#181816` | `rgba(24,24,22,.07)`    |

Two var groups because StyleX applies one theme per group per element: theme and accent are chosen independently.

`--dwash` (README:91, "Editor only", `:100`) is omitted: no screen in layers 0 to 3b draws the editor's draft wash, so the group has
the 28 keys above and no more. The issue that builds the editor adds `dwash` to `v5` and to `pitchTheme` and `paperTheme` with the
three README values (`rgba(217,160,74,.045)`, `.05`, `.08`).

shadcn mapping in `css/theme.css` (`:root` uses the paper value, `.dark` the obsidian value; the accent is slate):

| shadcn variable                                                                                                                             | v5 token                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `--background`                                                                                                                              | `--bg`                                                                                   |
| `--foreground`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground`, `--sidebar-accent-foreground` | `--ink`                                                                                  |
| `--card`, `--popover`                                                                                                                       | `--surf`                                                                                 |
| `--primary`, `--sidebar-primary`                                                                                                            | `--cta` (the main action is ink, never the accent: README:284)                           |
| `--primary-foreground`, `--sidebar-primary-foreground`                                                                                      | `--cta-ink`                                                                              |
| `--secondary`, `--muted`                                                                                                                    | `--chip`                                                                                 |
| `--muted-foreground`                                                                                                                        | `--ink3`                                                                                 |
| `--accent`, `--sidebar-accent`                                                                                                              | `--hov`                                                                                  |
| `--destructive`                                                                                                                             | `--danger`                                                                               |
| `--border`, `--sidebar-border`                                                                                                              | `--line`                                                                                 |
| `--input`                                                                                                                                   | `--line2`                                                                                |
| `--ring`, `--sidebar-ring`                                                                                                                  | `--acc`                                                                                  |
| `--sidebar`                                                                                                                                 | `--side`                                                                                 |
| `--sidebar-foreground`                                                                                                                      | `--ink2`                                                                                 |
| `--radius`                                                                                                                                  | `6px` (v5 README:134: buttons and inputs; the README defines no radius variable, `:128`) |

Components (props only; styles follow README §4 and §6):

```ts
AppShell(props: { sidebar: ReactNode; children: ReactNode })        // two columns, sidebar 240px (max 256px)
Sidebar(props: { workspaceName: string; header?: ReactNode; sections: SidebarSection[]; footer: ReactNode })
// `header`, when given, renders in place of the `workspaceName` text (issue 10 passes the workspace switcher)
type SidebarSection = { label?: string; items: SidebarItemProps[] }
SidebarItem(props: { label: string; href?: string; onClick?: () => void; icon?: ReactNode; count?: number;
  level?: 0 | 1 | 2; selected?: boolean; trailing?: ReactNode;
  render?: useRender.RenderProp })  // order: `render` wins; else `href` → <a href>; else <button type="button" onClick>; aria-current="page" when selected
TeamMark(props: { teamKey: string; open: boolean })                 // 18x18, radius 5, first two letters of teamKey
PageHeader(props: { title: string; actions?: ReactNode })
SyncStatus(props: { state: "synced" | "syncing" | "offline" | "conflict"; label: string })
// renders a 6px dot and the label in mono 11px, role="status"
```

`SidebarItem` navigation: `web-ui` cannot import the TanStack router, so the item renders a plain `<a href={href}>` when `href` is given (a `<button type="button" onClick>` when only `onClick` is) and
takes an optional `render` prop, the pattern `ui/sidebar.tsx` already uses (`import { useRender } from "@base-ui/react"` at `:3`;
`render?: useRender.RenderProp` at `:635`; `render: render ?? <button type="button" />` at `:655`). The app passes its router link, for
example `render={<Link to="/w/$slug" params={{ slug }} />}`, and `useRender` merges the item's props (`aria-current`, the StyleX props,
`children`) into that element. Issue 04's shell has no sections, so only the unit test exercises the paths; later issues pass
`render`.

`SyncStatus` dot per state (README:282, the sync-state rows):

| `state`    | Dot                                  | Token                                                     |
| ---------- | ------------------------------------ | --------------------------------------------------------- |
| `synced`   | solid                                | `--live`                                                  |
| `syncing`  | ring: 1.5px border, transparent fill | `--acc`                                                   |
| `offline`  | solid                                | `--ink3` (gray: working offline is normal, not a warning) |
| `conflict` | solid                                | `--danger`                                                |

| Edge case                            | Expected behavior                                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------- |
| `TeamMark` with a one-letter key     | Shows that one letter                                                                    |
| `SidebarItem` with `count = 0`       | No count shown                                                                           |
| `SidebarItem` `level` 2              | Left padding 42px and two hairline guides (README:166)                                   |
| Signed-in user with no workspace yet | Shell renders with workspace name `Rumik` and an empty Teams section (issue 10 fills it) |

Decision to record (rewrites `web-ui-and-tokens.md:30` in place): **v5 values behind the standard shadcn variable names** — registry
components match v5 screens unedited. _Rejected:_ keeping Niway purple for registry components next to v5 components. _Reopen when:_ a
registry component needs a color that has no v5 token. `:41` (the "Two disconnected palettes" gotcha) becomes "web uses v5; desktop
keeps the gray sheet until issue 20"; `:43` names `stylex/v5.stylex.ts` and `css/theme.css`; `:38` is deleted (the dark values are now
a product design).

## Acceptance criteria

- [ ] **AC1** (mechanical) `theme.test.ts` passes with the new pins and every `REQUIRED` variable is defined in `:root` and `.dark`.
- [ ] **AC2** (mechanical) `v5` has the 28 keys of the contract, `v5Accent` has `acc` and `accSoft`, and `pitchTheme`, `paperTheme`,
      `copperDark`, `jadeDark`, `monoDark`, `slatePaper`, `copperPaper`, `jadePaper` and `monoPaper` exist — test `v5 tokens define every
theme and accent` in `packages/tokens/src/v5.test.ts`: import `../stylex/v5.stylex` (as `src/stylex.test.ts:72-88` imports
      `tokens.stylex`), assert `Object.keys(v5)` has the 28 keys of the contract, `Object.keys(v5Accent)` equals `["acc", "accSoft"]`, and
      each theme export is defined.
- [ ] **AC3** (judgment) `SidebarItem` marks the selected item with `aria-current="page"`, hides a zero count, renders the element
      given by `render` with the item's props merged, renders a button when it has no `href`, and `SyncStatus` exposes `role="status"` with its label — tests `SidebarItem marks
the current page`, `SidebarItem hides a zero count`, `SidebarItem renders through the render prop`, `SidebarItem renders a button without href`, `SyncStatus announces its label`
      in `packages/web-ui/src/components/rumik/rumik.test.tsx`.
- [ ] **AC4** (judgment) Outcome O14, layer 0: signed in at `localhost:3004`, the shell shows the v5 sidebar on `#050505` (`--side`,
      obsidian), the canvas `#0A0A09`, Inter text and the email; screenshot in the PR via `cs-capture-evidence`.

## Verification

```sh
bun install
bun run --cwd packages/tokens test
bun run build --filter='@rumik/*'
bun run --cwd packages/web-ui test
bun run format
bun run verify
```

Commit `bun.lock` with the `@fontsource-variable/*` dependencies.

Before the change `v5.test.ts` and `rumik.test.tsx` fail to import their modules and `theme.test.ts` (new pins) fails on
`--background`.

## Stop and escalate if

- A registry component in `components/ui/` reads a variable missing from the mapping table.
- The StyleX compiler rejects two var groups themed on the same element.
- Rendering the shell requires a change inside `components/ui/` (vendored; see CLAUDE.md).
