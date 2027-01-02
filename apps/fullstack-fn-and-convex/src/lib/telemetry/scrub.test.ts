import { describe, expect, it } from "vitest";
import { scrubText } from "./scrub";

describe("scrubText", () => {
  it.each([
    ['Bad node "Acme roadmap" here', 'Bad node "…" here'],
    ["Cannot find 'Acme roadmap'", "Cannot find '…'"],
    ["Cannot find 'Ann's plan for Q3'.", "Cannot find '…'."],
    ["No issue named `Fix the login`", "No issue named `…`"],
    ["Hidden in (“Acme roadmap”)", "Hidden in (“…”)"],
  ])("removes a quoted phrase: %s", (text, clean) => expect(scrubText(text)).toBe(clean));

  it.each([
    "Cannot read properties of undefined (reading 'title')",
    "`editor.view` is not available",
    "It can't load and doesn't retry",
  ])("keeps what names the fault: %s", (text) => expect(scrubText(text)).toBe(text));
});
