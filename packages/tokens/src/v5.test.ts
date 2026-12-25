import { describe, expect, it } from "vitest";
import {
  copperDark,
  copperPaper,
  jadeDark,
  jadePaper,
  monoDark,
  monoPaper,
  paperTheme,
  pitchTheme,
  slatePaper,
  v5,
  v5Accent,
} from "../stylex/v5.stylex";

const V5_KEYS = [
  "side",
  "chrome",
  "bg",
  "col",
  "surf",
  "hov",
  "chip",
  "line",
  "line2",
  "ink",
  "ink2",
  "ink3",
  "cta",
  "ctaInk",
  "live",
  "pub",
  "pubInk",
  "dline",
  "dbadge",
  "dink",
  "agent",
  "agentBg",
  "urgent",
  "urgentInk",
  "danger",
  "started",
  "review",
  "spec",
  "prOpen",
  "scrim",
  "scrimPeek",
  "sheen",
  "shadow",
  "fontUi",
  "fontMono",
] as const;

// StyleX adds a runtime `__varGroupHash__` key to every defineVars result; it is
// not a token, so the key checks ignore it.
const tokenKeys = (group: object) => Object.keys(group).filter((key) => key !== "__varGroupHash__");

const THEMES = {
  pitchTheme,
  paperTheme,
  copperDark,
  jadeDark,
  monoDark,
  slatePaper,
  copperPaper,
  jadePaper,
  monoPaper,
};

describe("v5 tokens", () => {
  it("v5 tokens define every theme and accent", () => {
    expect(tokenKeys(v5).sort()).toEqual([...V5_KEYS].sort());
    expect(tokenKeys(v5Accent)).toEqual(["acc", "accSoft"]);
    for (const [name, theme] of Object.entries(THEMES)) {
      expect(theme, name).toBeDefined();
    }
  });
});
