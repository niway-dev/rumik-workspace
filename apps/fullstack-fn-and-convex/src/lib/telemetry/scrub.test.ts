import { describe, expect, it } from "vitest";
import { scrubText } from "./scrub";

describe("scrubText", () => {
  it.each([
    ['Bad node "Acme roadmap" here', 'Bad node "…" here'],
    ["Cannot find 'Acme roadmap'", "Cannot find '…'"],
    ["Cannot find 'Ann's plan for Q3'.", "Cannot find '…'."],
    ["Cannot find 'Acme\nroadmap'", "Cannot find '…'"],
    ["Cannot find 'Acme roadmap", "Cannot find '…'"],
    ["Invalid {'Acme roadmap'}, x>'Acme'", "Invalid {'…'}, x>'…'"],
    ["Can't merge 'Acme roadmap''Ann'", "Can't merge '…''…'"],
    ["Unknown workspace 'acme' (reading 'two words')", "Unknown workspace '…' (reading '…')"],
    [`Cannot find '${"secret ".repeat(1_000)}`, "Cannot find '…'"],
    ["No issue named `Fix the login`", "No issue named `…`"],
    ["Hidden in (“Acme roadmap”)", "Hidden in (“…”)"],
  ])("removes quoted text: %s", (text, clean) => expect(scrubText(text)).toBe(clean));

  it.each([
    "Cannot read properties of undefined (reading 'title')",
    "Failed to execute 'insertBefore' on 'Node': not a child of this node",
    "It can't load and doesn't retry",
  ])("keeps what names the fault: %s", (text) => expect(scrubText(text)).toBe(text));
});
