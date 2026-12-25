/*
 * v5 design tokens for StyleX, literal values from docs/design/v5/README.md
 * (section 3). `v5` holds the obsidian column (the default), and each theme
 * below overrides the color and shadow keys of one theme column. `v5Accent`
 * holds the slate accent (the default); each accent export overrides `acc` and
 * `accSoft` for one accent in one mode.
 *
 * Theme and accent are separate var groups because StyleX applies one theme
 * per group per element: apply `pitchTheme` or `paperTheme` with
 * `stylex.props(...)` and an accent with `stylex.props(copperDark)` on the same
 * root.
 *
 * Change these values, not component styles, to rebrand.
 */

import * as stylex from "@stylexjs/stylex";

export const v5 = stylex.defineVars({
  // Obsidian (default)
  side: "#050505",
  // v6: the desktop tab bar strip, between the sidebar and the canvas tone.
  chrome: "#080808",
  bg: "#0A0A09",
  col: "#0E0E0D",
  surf: "#131312",
  hov: "#1C1C1B",
  chip: "#191918",
  line: "rgba(255,255,250,.08)",
  line2: "rgba(255,255,250,.16)",
  ink: "#E6E6E3",
  ink2: "#A1A19A",
  ink3: "#85857D",
  cta: "#E6E6E3",
  ctaInk: "#0A0A09",
  live: "#3FB984",
  pub: "#3FB984",
  pubInk: "#06140D",
  dline: "rgba(217,160,74,.55)",
  dbadge: "rgba(217,160,74,.14)",
  dink: "#E0AE5B",
  agent: "#56B6C2",
  agentBg: "rgba(86,182,194,.12)",
  urgent: "#E57343",
  urgentInk: "#1B0D06",
  danger: "#E07A7A",
  // Status wedges and pull request states: a fill or a dot, never text.
  started: "#7C9BEA",
  review: "#968AC9",
  spec: "#4CC38A",
  prOpen: "#4CC38A",
  // The backdrop behind a dialog or a sheet.
  scrim: "rgba(0,0,0,.1)",
  scrimPeek: "rgba(0,0,0,.55)",
  sheen: "inset 0 1px 0 rgba(255,255,255,.04)",
  shadow: "0 18px 48px rgba(0,0,0,.7)",
  fontUi: '"Inter Variable", system-ui, sans-serif',
  fontMono: '"JetBrains Mono Variable", ui-monospace, monospace',
});

export const pitchTheme = stylex.createTheme(v5, {
  side: "#000000",
  chrome: "#000000",
  bg: "#000000",
  col: "#070707",
  surf: "#0E0E0E",
  hov: "#1B1B1B",
  chip: "#161616",
  line: "rgba(255,255,255,.09)",
  line2: "rgba(255,255,255,.18)",
  ink: "#E6E6E3",
  ink2: "#A1A19A",
  ink3: "#85857D",
  cta: "#E6E6E3",
  ctaInk: "#000000",
  live: "#3FB984",
  pub: "#3FB984",
  pubInk: "#06140D",
  dline: "rgba(217,160,74,.55)",
  dbadge: "rgba(217,160,74,.14)",
  dink: "#E0AE5B",
  agent: "#56B6C2",
  agentBg: "rgba(86,182,194,.12)",
  urgent: "#E57343",
  urgentInk: "#1B0D06",
  danger: "#E07A7A",
  started: "#7C9BEA",
  review: "#968AC9",
  spec: "#4CC38A",
  prOpen: "#4CC38A",
  scrim: "rgba(0,0,0,.1)",
  scrimPeek: "rgba(0,0,0,.55)",
  sheen: "inset 0 1px 0 rgba(255,255,255,.05)",
  shadow: "0 18px 48px rgba(0,0,0,.8)",
});

export const paperTheme = stylex.createTheme(v5, {
  side: "#F2F1ED",
  chrome: "#EAE8E2",
  bg: "#F7F6F3",
  col: "#EFECE6",
  surf: "#FFFFFF",
  hov: "#ECEAE4",
  chip: "#F6F5F1",
  line: "rgba(24,24,22,.10)",
  line2: "rgba(24,24,22,.20)",
  ink: "#181816",
  ink2: "#5C5C55",
  ink3: "#686861",
  cta: "#181816",
  ctaInk: "#F7F6F3",
  live: "#1D734E",
  pub: "#1D734E",
  pubInk: "#FFFFFF",
  dline: "rgba(165,105,20,.55)",
  dbadge: "rgba(217,160,74,.16)",
  dink: "#8A570C",
  agent: "#13656F",
  agentBg: "rgba(19,101,111,.10)",
  urgent: "#C84B1F",
  urgentInk: "#FFFFFF",
  danger: "#B93A3A",
  started: "#5577D6",
  review: "#7A6CB8",
  spec: "#269865",
  prOpen: "#269865",
  scrim: "rgba(24,24,22,.28)",
  scrimPeek: "rgba(0,0,0,.55)",
  sheen: "0 0 transparent",
  shadow: "0 18px 48px rgba(24,24,22,.16)",
});

export const v5Accent = stylex.defineVars({
  acc: "#6C8EEF",
  accSoft: "rgba(108,142,239,.14)",
});

export const copperDark = stylex.createTheme(v5Accent, {
  acc: "#D4825A",
  accSoft: "rgba(212,130,90,.14)",
});

export const jadeDark = stylex.createTheme(v5Accent, {
  acc: "#3FB984",
  accSoft: "rgba(63,185,132,.14)",
});

export const monoDark = stylex.createTheme(v5Accent, {
  acc: "#E6E6E3",
  accSoft: "rgba(230,230,227,.10)",
});

export const slatePaper = stylex.createTheme(v5Accent, {
  acc: "#3B5FC0",
  accSoft: "rgba(59,95,192,.10)",
});

export const copperPaper = stylex.createTheme(v5Accent, {
  acc: "#A2512A",
  accSoft: "rgba(162,81,42,.10)",
});

export const jadePaper = stylex.createTheme(v5Accent, {
  acc: "#1D734E",
  accSoft: "rgba(29,115,78,.10)",
});

export const monoPaper = stylex.createTheme(v5Accent, {
  acc: "#181816",
  accSoft: "rgba(24,24,22,.07)",
});
