# Rumik — Design System Technical Spec & Prompts (Claude Design + Nano Banana)

> **Product / Repo:** **Rumik** (`rumik-workspace` · `rumik.*`) — _from Quechua `Rumi` (stone) + `K'uchu` (angle) + `-k` (maker/agent), inspired by Cusco's Twelve-Angled Stone: interlocking blocks with zero mortar and sub-millimeter precision._  
> **Category:** Local-first, keyboard-first workspace for docs, specs, and issues — built for human & AI agent teams on Convex (open `.md`, `.json`, `.sqlite` formats + CLI/MCP/APIs — Bring Any AI).  
> **Logo mark cue:** Minimalist 12-angled geometric stone polygon or two matte charcoal blocks interlocking on a razor-sharp `1px` seam with zero gap.  
> **Purpose:** Ready-to-use technical brief and prompts for **Claude Design** (interactive component system + StyleX tokens + full dashboard prototype) and **Nano Banana** (high-craft UI visual mockups).

---

## 1. Aesthetic Direction & Anti-Patterns

### Core Design Thesis: **"Calm Technical Craft" (Obsidian × Linear × Superhuman Docs)**

Build a workspace that feels like a precision instrument you can live inside for 8 hours a day without visual fatigue.

- **What to channel (Positive References):**
  - **Obsidian (Minimal / Make.md aesthetic):** Calm, matte charcoal canvas (`#141414` / `#191919` sidebar, `#1C1C1C` editor), clean collapsible folder/workspace tree, **structured frontmatter Properties block directly below the document title**, unobtrusive `Type '/' for commands` Markdown flow, and **CSS-variable themeability** (ready for user themes and plugins).
  - **Linear:** Razor-sharp typographic hierarchy, effortless keyboard-first navigation (`⌘K`), compact status indicators, clean collapsible Kanban rails, zero wasted chrome.
  - **Superhuman Docs & iA Writer:** Editorial reading/writing rhythm, generous line-height and margins inside documents, calm focus.
  - **Craft & Plain:** Refined `1px` hairline borders, subtle surface elevation, warm off-white paper light mode (`#FAF9F6` / `#FFFFFF`) that feels as intentional as dark mode.

- **What to strictly AVOID (Explicit Anti-Patterns):**
  - **NO `itsaplan.dev`-style overload:** Never stack two dense navigation bars (`FOR PM` + `FOR AGENTS` + sub-views) above the board; never put 4 micro-icons on every column header; never cram 6 colored pills + `Created/Updated` timestamps + nested lists onto every default Kanban card; never expose 16 toggles at once in an always-visible panel.
  - **NO ClickUp rainbow bloat:** Never use saturated primary-colored pill clutter, loud gradients, thick margins, or gamified badges.
  - **NO Neobrutalism:** Zero thick black borders, zero hard offset shadows, zero sticker-style visual noise.
  - **NO generic "AI dark purple neon" SaaS clichés:** Avoid glowing purple gradients, sparkle icons everywhere, or floating chatbot bubbles.

---

## 2. Signature Visual Grammar: Live vs. Private Draft ("Tracing Paper")

The #1 product differentiator — **Confluence-style Private Drafts & AI Agent Changesets** — must be readable in **1 second** from any screenshot:

| State                                 | Visual Treatment                                                                                                                                                                                    | Meaning                                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Live (Published)**                  | Crisp matte surface (`--surface-card`), solid `1px` hairline border (`--border-subtle`), clean ink typography.                                                                                      | Canonical workspace state visible to the whole team.                                    |
| **Private Draft (Human or AI Agent)** | **"Tracing-Paper" Overlay:** `1px dashed` border (`--draft-border`), ultra-subtle warm amber or blueprint tint (`--draft-tint`, ~6% opacity), tiny `Draft` or `Agent Draft` micro-tag in monospace. | Private to the owner across devices/agents; invisible to everyone else until `Publish`. |
| **Draft Diff Floating Bar**           | Docked bottom-center floating pill (only visible when a draft has pending ops): `Draft: Auth Redesign · +4 created · 6 edited` + `Diff` + `Discard` + primary `Publish 10 changes` button.          | Instant review-and-publish loop without cluttering permanent chrome.                    |

---

## 3. StyleX Token System (Themeable / Plugin-Ready from Day 1)

All tokens compile through **StyleX** (`stylex.defineVars` + `stylex.createTheme`) backed by CSS custom properties so users can install or write Obsidian-style themes without runtime overhead.

### Color & Surface Tokens

| Token                   | Dark Mode ("Warm Obsidian")                           | Light Mode ("Technical Paper") | Role                                    |
| ----------------------- | ----------------------------------------------------- | ------------------------------ | --------------------------------------- |
| `--bg-canvas`           | `#121211`                                             | `#F7F6F3`                      | App shell & board backdrop              |
| `--bg-sidebar`          | `#161615`                                             | `#F2F1ED`                      | Left workspace/doc tree                 |
| `--bg-surface`          | `#1B1B19`                                             | `#FFFFFF`                      | Cards, editor canvas, panels            |
| `--bg-surface-hover`    | `#222220`                                             | `#F4F3EF`                      | Row/card hover elevation                |
| `--border-hairline`     | `rgba(255, 255, 250, 0.08)`                           | `rgba(24, 24, 22, 0.08)`       | Default `1px` dividers & card edges     |
| `--border-strong`       | `rgba(255, 255, 250, 0.15)`                           | `rgba(24, 24, 22, 0.16)`       | Focused inputs, active selection        |
| `--text-primary`        | `#ECECE8`                                             | `#1A1A18`                      | Titles, body copy                       |
| `--text-secondary`      | `#9A9A92`                                             | `#63635C`                      | Metadata, properties labels             |
| `--text-muted`          | `#66665F`                                             | `#989890`                      | Placeholders, subtle hints              |
| `--accent-primary`      | `#E5E5DF` (ink-invert) or `#5E81AC` (calm steel-blue) | `#1F1F1D` or `#3B6291`         | Primary CTA, focus ring                 |
| `--signal-live`         | `#3FB984`                                             | `#248A5E`                      | Synced LED, Done status, Publish CTA    |
| `--signal-draft-border` | `rgba(217, 160, 74, 0.55)`                            | `rgba(184, 120, 26, 0.50)`     | `1px dashed` tracing-paper draft border |
| `--signal-draft-bg`     | `rgba(217, 160, 74, 0.06)`                            | `rgba(217, 160, 74, 0.08)`     | Subtle draft card/doc tint              |
| `--signal-agent`        | `#56B6C2`                                             | `#1B7F8C`                      | Active AI Agent Claim Lease indicator   |
| `--signal-danger`       | `#D96B6B`                                             | `#C24141`                      | Conflict, blocked, destructive          |

### Typography & Spacing Tokens

- **UI Sans:** `Inter` / `Geist` (`-0.015em` tight tracking on titles; `13px` UI chrome; `15px / 1.65` inside document editor).
- **Technical Mono (tabular-nums):** `JetBrains Mono` / `Geist Mono` (`11px–12px`) for issue keys (`RMK-142`), `headRev` (`r5`), agent leases, keyboard hints (`⌘K`), diff counts (`+4 / ~6`), and live usage cost (`$0.04`).
- **Spacing Scale:** Strict 4px grid (`4, 8, 12, 16, 20, 24, 32`).
- **Radii:** Crisp restrained geometry (`6px` buttons/pills, `8px` cards, `10px` panels/drawers).

---

## 4. Component System Inventory (12 Core Components)

1. **Workspace Shell (`AppShell`):** Left collapsible tree (`240px`), single minimal top bar (`44px`), main canvas (Board / List / Doc Editor), optional slide-over Inspector (`320px`). Zero double-stacked navbars.
2. **Collapsible Workspace & File Tree (`SidebarTree`):** Obsidian-clean nested hierarchy unifying Projects, Views (`Board`, `List`), Docs/Specs folders (`Architecture`, `Specs`, `Playbooks`), and a dedicated `Private Drafts (2)` section. Bottom footer holds **Sync LED** (`● Synced · 0ms`) + compact `⌘K` trigger.
3. **Minimal Single-Row Header (`TopBar`):** Breadcrumb (`Niway / Auth Redesign`) on the left · Segmented view switcher (`Board | List | Docs`) in center-left · Quiet right actions: `Draft Mode` toggle, `Filter`, `Display` (progressive disclosure popover — closed by default), and `New` (`C`).
4. **Kanban Column & Collapsible Rail (`BoardColumn`):** Calm header with status dot + name + muted count (`In Progress · 3`) + subtle `+` on hover ONLY (no 4-icon clutter). Collapsed columns shrink into a crisp `36px` vertical rail (`Todo · 7`).
5. **Flexible, Breathable Issue Card (`IssueCard`):**
   - **Clean default (progressive disclosure, NOT a rigid hard cap):** By default, cards open calm and scannable: monospace ID (`RMK-11`) + subtle priority mark + optional cyan Agent Lease dot, clean title, at most 1–2 muted low-saturation tags, and compact `20px` avatar.
   - **Full team flexibility:** Teams and users can freely show/hide any additional properties (`Due date`, `Estimate`, `Subtasks`, `Updated`, custom fields) via the `Display` popover whenever their workflow needs it — cleanly structured so even rich cards never collapse into ClickUp rainbow chaos.
6. **Private Draft Card & Overlay (`DraftIssueCard` + `DraftReviewBar`):** Same card anatomy rendered with `--signal-draft-border` (`1px dashed`) + `--signal-draft-bg` + subtle corner chip (`+ New draft` / `~ Edited` / `Agent: Claude`). Paired with the docked `DraftReviewBar` at bottom center.
7. **Obsidian × Notion Hybrid Document / Spec Editor (`DocEditor`):**
   - Centered readable column (`max-width: 720px`) on calm `--bg-surface` canvas.
   - Big crisp editable title (`28px`, bold).
   - **Frontmatter Properties Block** directly beneath title (inspired by Obsidian Properties + Notion): compact key-value rows (`Status`, `Linked Issue RMK-11`, `Tags`, `Owner`, `+ Add property`) with subtle hairline divider below.
   - **Markdown + Block Body:** Clean `Type '/' for commands` placeholder, live Markdown formatting, slash-command menu (Heading, Checklist, Callout, Code Block, Issue Link `[[RMK-11]]`, Diff Block), subtle drag handle on block hover only, and **Draft vs. Published** header pill (`Unpublished edits · Publish`).
8. **Draft Diff Review Drawer (`ChangesetDrawer`):** Clean split/unified diff panel listing every issue/doc touched in a changeset (`+4 created · 6 modified · 1 archived`), highlighting live drift conflicts if `baseRev < headRev`, with `Discard` and `Publish` actions.
9. **Agent Claim Lease Pill (`AgentLeaseBadge`):** Compact monospace badge (`🤖 Agent Runner · leased 14m · PR #48`) showing active agent provenance without turning the board into an AI chat screen.
10. **Sync & Freshness Indicator (`SyncStatusPill`):** Quiet 1-line status in sidebar/doc header: `● Synced` (green dot), `◐ Syncing` (subtle pulse during 150 ms adaptive doc refresh), or `○ Offline · 2 queued` (amber dot).
11. **Command Palette (`CommandMenu ⌘K`):** Fast keyboard-first overlay powered by Base UI — jump to any issue/doc locally in `0 ms`, toggle Draft mode, switch themes, or run quick actions.
12. **Progressive Display Popover (`DisplayPopover`):** Compact Base UI popover (hidden until clicked) for toggling grouping, empty columns, and optional card properties — keeping the main canvas serene.

---

## 5. Ready-to-Paste Prompt for **Claude Design**

```markdown
Design a complete, interactive Design System and Workspace Dashboard for **Rumik** — an open-source, local-first, AI-native project manager and spec editor combining the speed/precision of Linear, the calm Markdown + frontmatter properties workspace of Obsidian, and Confluence-style Private Drafts before publishing.

### Aesthetic Direction ("Calm Technical Craft")
- **Theme:** Start in Dark Mode ("Warm Obsidian": `#121211` canvas, `#161615` sidebar, `#1B1B19` cards/editor, `rgba(255,255,250,0.08)` 1px hairlines, `#ECECE8` ink text, `#9A9A92` secondary text) AND include a seamless Light Mode toggle ("Technical Paper": `#F7F6F3` canvas, `#FFFFFF` cards/editor, `#1A1A18` ink).
- **Typography:** Inter / Geist for UI + JetBrains Mono (tabular numerals) for issue IDs (`RMK-11`), revisions (`r5`), agent leases, diff counts, and keyboard shortcuts.
- **Strictly AVOID:** ClickUp-style loud rainbow pills, neobrutalism, glowing purple AI gradients, double-stacked navbars, timestamp-cluttered cards (`Created/Updated` on every card), or 4-icon column headers.

### Architecture & Component System to Build (React + StyleX-style CSS Custom Properties + Base UI patterns)
Build an interactive prototype with **3 switchable views** in the top switcher (`Board` · `Spec Editor` · `Components`):

1. **View 1 — Unified Kanban Board with Private Draft "Tracing-Paper" Overlay:**
   - Single-row minimal top bar (`44px`): breadcrumb (`Niway / Core Sync`), view tabs (`Board | Spec Editor | Components`), `Private Draft Overlay` toggle (ON by default to showcase the differentiator), `Filter`, `Display` popover (closed by default), and `⌘K`.
   - Left collapsible Obsidian-style sidebar (`240px`): Projects, Views, Docs tree (`Architecture`, `Specs`, `Playbooks`), `Private Drafts (1)` section, and quiet bottom status `● Synced · 0ms`.
   - Clean Kanban columns: `Backlog (6)`, a collapsed vertical rail `Todo (7)` (`36px` wide), `In Progress (3)`, `In Review (2)`.
   - **Clean, breathable default cards (with full user flexibility):** Default cards show Mono ID + subtle priority indicator + optional cyan Agent Lease dot, crisp title, 1–2 muted low-saturation tags (tiny dot + neutral text, NO loud pills), and small avatar — while the `Display` popover lets teams flexibly toggle any extra properties (`Due date`, `Subtasks`, `Estimate`, custom fields) without turning the board into visual chaos.
   - **Private Draft Tracing-Paper Cards:** 2–3 cards proposed by an AI agent appear with `1px dashed` warm-amber borders (`rgba(217,160,74,0.55)`), subtle 6% amber tint, and a compact `Agent Draft · +New` or `~Edited` tag.
   - **Floating Draft Review Bar** docked bottom-center: `Private Draft: Auth & Sync Refactor · +2 created · 2 edited` + `Review Diff` (opens clean slide-over diff drawer) + `Discard` + crisp `Publish 4 changes` button.

2. **View 2 — Obsidian × Notion Hybrid Spec / Doc Editor:**
   - Same calm left file tree (`Work > Specs > RMK-11-tiered-sync.md`).
   - Centered `720px` editorial canvas with large crisp title (`Tiered Local-First Sync Spec`), top-right `Private Draft · Publish` pill and `● Synced (r5)` status.
   - **Obsidian-style Frontmatter Properties block** directly below the title (`Status: Spec Review`, `Issue: RMK-11`, `Tags: architecture, sync`, `Agent: Claude Code`, `+ Add property`) separated by a hairline divider.
   - Clean Markdown block body with a subtle `Type '/' for commands` hint, a callout block, a checklist, an inline issue reference pill (`[[RMK-12]]`), and an interactive `/` slash command popover preview.

3. **View 3 — Design System Specimen Sheet:**
   - Interactive showcase of all tokens (Warm Obsidian Dark & Technical Paper Light), typography scale, Live vs. Private Draft tracing-paper cards, Agent Lease badges, Sync status LEDs, Frontmatter Properties rows, Buttons, Inputs, and `⌘K` Command Palette.
```

---

## 6. Ready-to-Paste Prompts for **Nano Banana** (Visual Mockup Generation)

### Prompt A — Main Workspace Dashboard (Board + Private Draft Tracing-Paper Overlay)

```text
High-resolution minimalist macOS desktop UI design mockup of a modern AI-native project management app called "Rumik", inspired by the crisp precision of Linear and the calm matte darkness of Obsidian. Warm charcoal dark mode (#121211 backdrop, #161615 left sidebar, #1B1B19 cards, ultra-thin 1px subtle borders, zero neon gradients, zero ClickUp color clutter).
Layout: Left slim file-and-project tree sidebar (240px) with Projects, Specs folder, "Private Drafts (1)" item, and a subtle green dot "Synced · 0ms" at bottom. Single minimal top header bar (44px) with breadcrumb "Niway / Core", clean segmented tabs "Board | List | Docs", and a subtle "Draft Overlay: ON" toggle.
Main area: Clean 4-column Kanban board — "Backlog 6", a sleek collapsed vertical column rail "Todo 7", "In Progress 3", "In Review 2". Every card is ultra-clean with generous whitespace and at most 3 lines: monospace ID (RMK-11), crisp off-white title, 1–2 muted low-saturation label dots, and a tiny avatar. No timestamps or cluttered footers.
Signature detail: Two cards proposed by an AI agent use a refined "tracing paper" style — 1px dashed warm amber border, very faint translucent amber tint, and a tiny monospace tag "Agent Draft · +New". Floating cleanly at the bottom center is a sleek dark pill bar: "Private Draft · +2 created · 2 edited | Review Diff | Discard | Publish 4 changes". Crisp Inter & JetBrains Mono typography, editorial architectural restraint, ultra-sharp UI render, 16:9 widescreen.
```

### Prompt B — Obsidian × Notion Hybrid Spec/Doc Editor

```text
High-resolution minimalist desktop UI mockup of a Markdown spec and document editor inside a workspace app called "Rumik", combining Obsidian's calm distraction-free canvas with Linear's precision and Superhuman Docs' typography. Warm matte dark charcoal (#141414 sidebar, #1A1A1A editor canvas, crisp 1px hairline dividers, off-white #ECECE8 ink text).
Left sidebar (240px): clean nested folder tree ("Work > Architecture > tiered-sync-spec.md" highlighted subtly).
Main centered editorial column (720px max width): Top subtle status bar with "Unpublished Draft" amber pill, "Synced r5", and a clean "Publish" button. Large crisp document title "Tiered Local-First Sync Spec". Directly below the title is a sleek Obsidian-style Frontmatter Properties table with subtle icons and monospace values: "Status: Spec Review", "Linked Issue: RMK-11", "Tags: sync, architecture", "+ Add property", separated by a thin hairline rule.
Below the rule: clean Markdown prose, a refined left-bordered technical callout block, a neat checklist, an inline linked ticket chip "RMK-14", and a subtle open "/" slash-command popover menu floating neatly beside the cursor. Ultra-clean, zero visual noise, Inter + JetBrains Mono typography, 16:9 widescreen.
```

### Prompt C — Complete Component System Sheet (Dark + Warm Light Split)

```text
Clean architectural UI design system specimen sheet for a developer workspace tool called "Rumik", presented in a refined split canvas: left half in Warm Obsidian Dark Mode (#121211 / #1B1B19) and right half in Technical Paper Light Mode (#F7F6F3 / #FFFFFF). Swiss grid alignment, hairline 1px borders, zero neobrutalism, zero loud colors.
Showcasing neatly labeled UI component groups:
1. Typography scale (Inter UI + JetBrains Mono tabular IDs like RMK-142).
2. Issue Card comparison: Live Solid Card (1px solid border) next to Private Draft Tracing-Paper Card (1px dashed warm amber border + subtle tint + "Agent Draft" tag).
3. Obsidian-style Frontmatter Properties block + Slash command menu popover.
4. Floating Draft Publish Bar ("+4 created · 6 edited | Discard | Publish"), Agent Claim Lease pill (muted cyan dot + "Agent Runner · 14m"), Sync status indicators ("Synced 0ms", "Syncing", "Offline · 2 queued"), and a sleek Command Palette (⌘K).
Editorial Dieter Rams meets Linear & iA Writer aesthetic, crisp vector-sharp UI presentation, 16:9 widescreen.
```
