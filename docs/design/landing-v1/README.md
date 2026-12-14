# Rumik landing v1 (proposed baseline)

## 1. One-minute block

Commercial landing page mockup for Rumik (`/` route for signed-out visitors), aligned with the
[v5](../v5/README.md) and [v6](../v6/README.md) "Deep Obsidian Precision" design system.

- **Status:** proposed baseline, captured on 2026-12-14 from the owner's Claude Design export; not
  implemented in `apps/fullstack-fn-and-convex/src/routes/index.tsx` yet.
- **Nature of the files:** self-contained static HTML/CSS/JS mockups with inlined variable WOFF2
  fonts (`Inter` and `JetBrains Mono` from `@fontsource-variable`). `LandingMobile.dc.html` differs
  from `Landing.dc.html` only by `<html class="mobile" lang="en">` (15 bytes). `Rumik.html` is a
  side-by-side iframe preview harness showing Desktop (1440px) and Mobile (390px).
- **Target implementation:** StyleX + `@rumik/tokens` + `@rumik/web-ui` in
  `apps/fullstack-fn-and-convex/src/routes/index.tsx` (without duplicating inline WOFF2 fonts).

| File                    | Size (bytes) | Shows                                                              |
| ----------------------- | -----------: | ------------------------------------------------------------------ |
| `Landing.dc.html`       |      148,797 | Full interactive desktop landing (Deep Obsidian + Technical Paper) |
| `LandingMobile.dc.html` |      148,812 | Same page locked to `390px` mobile container width                 |
| `Rumik.html`            |          651 | Side-by-side iframe harness (`Desktop · 1440` + `Mobile · 390`)    |

## 2. Integrity

Check with `sha256sum docs/design/landing-v1/canvas/*`. These files are frozen (and ignored by
`.oxfmtrc.json`); design revisions belong in `landing-v2/`, not in-place edits.

| File                    | sha256                                                             |
| ----------------------- | ------------------------------------------------------------------ |
| `Landing.dc.html`       | `0f64f1c1f81a53c42f77341d71022eaa6a042a8b6f8f43fe2cb4b5267439881c` |
| `LandingMobile.dc.html` | `ad4b26b806af41f18daef8b7f5f0cbd68c842d2a26e2a49dd5b388c5ddb76994` |
| `Rumik.html`            | `80135c03b7eac595c8b012fc857f39fc02c680bc6edde77bed036b96191b0e9a` |

### Screenshots

Static renders captured at 1440px and 390px in Deep Obsidian (top 4000px):

| Capture | File                                                 |
| ------- | ---------------------------------------------------- |
| Desktop | [`screenshots/desktop.png`](screenshots/desktop.png) |
| Mobile  | [`screenshots/mobile.png`](screenshots/mobile.png)   |

## 3. Sections covered

1. **Sticky header:** Rumik 12-angled stone mark, nav links (`Product`, `Agents`, `Docs & Sync`,
   `Deployment`, `GitHub`), theme toggle (Deep Obsidian / Technical Paper), `Sign In`
   (`/auth/login`), `Get Started` (`/auth/signup`).
2. **Hero:** Subtle procedural topographic background, MIT/local-first eyebrow, H1 (_"One workspace
   for specs, issues, and AI agents."_), dual CTAs (`Get Started`, `Self-Host on GitHub`), and an
   interactive 3-tab product preview (`Board & Drafts`, `Spec Editor`, `Diff & Publish`).
3. **Problem strip:** 3-column contrast (_Every bot becomes a seat_, _Live edits collide_, _Specs
   stay behind_).
4. **Feature bento:** 4 blocks with real Rumik UI fragments (_Draft on your own board_, _Give agents
   a clear scope_, _Keep the files you write_, _Work through a disconnect_).
5. **Deployment & pricing philosophy:** 3 paths without unvalidated commercial dollar figures
   (_Self-hosted · MIT / Free forever_, _Bring your own Convex / Your cloud, your bill_, _Managed
   Cloud · Early Access / Usage-based_), plus the `10 humans + 40 AI agents = 0 seat fees` callout.
6. **Longevity strip, final CTA & footer.**

## 4. Review findings to fix during StyleX implementation

Keep the visual composition and tone, and address these items when porting to
`apps/fullstack-fn-and-convex/src/routes/index.tsx`:

1. **Technical Paper contrast:** `.publish` uses `#071d13` text on `#10764b` (`--live`) in light
   mode (~2.9:1, fails WCAG AA). Use v5's `--pub-ink: #FFFFFF` in Paper and apply Paper overrides
   for `--dline`, `--dbadge`, and `--agent-bg`.
2. **Board card overlap & sample domain leakage:** In the hero board preview, add bottom clearance
   so the floating `Private draft · Review diff · Publish 3` pill does not cover the bottom cards,
   and replace `RMK-33` / `RMK-31` (`Video` export tickets) with Rumik core/sync/agent examples.
3. **Demo state consistency:**
   - Align `RMK-11` across Tab 0, the Bento comparison card, and Tab 2 (`Live drift`).
   - In Tab 1 (`Spec Editor`), style removed diff lines with `--danger` (not `--live`) and respect
     the `Take live` vs. `Keep mine` choice when applying the mock publish.
   - Make `Publish 3` either perform the mock publish or clearly label it as `Review & publish` so
     it is distinct from `Review diff`.
   - Align the sidebar filename (`tiered-sync.md` vs. `RMK-11-tiered-sync.md`).
4. **Accuracy against shipped layers (`docs/architecture.md`):** Layer 8a (`/agent/v1` HTTP routes,
   keys, leases) is shipped, while Layer 8b (CLI & MCP) is planned — phrase CLI/MCP accurately (not
   as already shipped) until Layer 8b lands. Qualify `0 ms` as local read latency or soften it.
5. **Mobile navigation & accessibility:** Include `Sign In` inside the mobile menu drawer
   (`<=950px`), toggle `aria-expanded` on `#menu`, use proper `role="tablist"`/`role="tab"`/`aria-selected`
   on the hero preview tabs, keep heading order sequential (`h2` -> `h3`), and bump `<10px` mobile
   meta text (`9px`) up to at least `11px`.
6. **Clean implementation hygiene:** Replace `U+3000` full-width spaces with StyleX `gap`/`margin`,
   replace Unicode UI symbols (`⌕`, `◌`, `◐`, `◑`, etc.) with crisp `1.5px`-stroke SVG glyphs from
   `@rumik/web-ui`, and load fonts from the app's existing `@fontsource-variable` setup rather than
   base64-inlining WOFF2s.
