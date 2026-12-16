import { describe, expect, it } from "vitest";
import {
  MAX_INLINE_TAGS,
  extractInlineTags,
  inlineTagKeys,
  isEligibleTag,
  scanTags,
  tagKey,
} from "../tags";

const p = (...content: unknown[]) => ({ type: "paragraph", content });
const text = (value: string, marks?: string[]) => ({
  type: "text",
  text: value,
  ...(marks === undefined ? {} : { marks: marks.map((type) => ({ type })) }),
});
const doc = (...blocks: unknown[]) => ({ type: "doc", content: blocks });

describe("tag grammar", () => {
  it("isEligibleTag: letters, digits, _ and -, starting with a letter or digit; no colors or numbers", () => {
    expect(isEligibleTag("launch")).toBe(true);
    expect(isEligibleTag("q4-plan_b")).toBe(true);
    expect(isEligibleTag("café")).toBe(true);
    expect(isEligibleTag("-x")).toBe(false);
    expect(isEligibleTag("a.b")).toBe(false);
    expect(isEligibleTag("123")).toBe(false);
    expect(isEligibleTag("123", { allowNumericOnly: true })).toBe(true);
    expect(isEligibleTag("ff00aa")).toBe(false);
    expect(isEligibleTag("facade")).toBe(true);
  });

  it("scanTags: needs a block start or whitespace before the hash and a clean follower", () => {
    expect(scanTags("#a b #c").map((m) => m.tag)).toEqual(["a", "c"]);
    expect(scanTags("x#a #b#c #d/e #f@g #h\\i").map((m) => m.tag)).toEqual([]);
    expect(scanTags("## Plan").map((m) => m.tag)).toEqual([]);
    expect(scanTags(`#${"a".repeat(61)}`)).toEqual([]);
  });

  it("tagKey strips hashes, composes and lower-cases", () => {
    expect(tagKey("##Launch")).toBe("launch");
    expect(tagKey("Café")).toBe("café");
  });
});

describe("extractInlineTags / inlineTagKeys", () => {
  it("reads tags across blocks and lists, deduplicated case-insensitively in first-seen order", () => {
    const body = doc(p(text("#Launch then #q4")), {
      type: "bulletList",
      content: [{ type: "listItem", content: [p(text("#launch #z"))] }],
    });
    expect(extractInlineTags(body).map((t) => [t.tag, t.count])).toEqual([
      ["Launch", 2],
      ["q4", 1],
      ["z", 1],
    ]);
    expect(inlineTagKeys(body)).toEqual(["launch", "q4", "z"]);
  });

  it("ignores code blocks, code and link marks, and atoms in the middle of a word", () => {
    const body = doc(
      { type: "codeBlock", content: [text("#in-block")] },
      p(text("#in-code", ["code"]), text(" "), text("#in-link", ["link"]), text(" #real")),
      p(text("#a"), { type: "wikiLink" }, text("#b")),
    );
    expect(inlineTagKeys(body)).toEqual(["real", "a"]);
  });

  it("never throws on a damaged body", () => {
    for (const bad of [null, undefined, 3, "x", [], { content: 5 }, { content: [null, 1, "x"] }]) {
      expect(inlineTagKeys(bad)).toEqual([]);
    }
  });

  it("caps the projection", () => {
    const many = Array.from({ length: MAX_INLINE_TAGS + 20 }, (_, i) => `#t${i}`).join(" ");
    expect(inlineTagKeys(doc(p(text(many))))).toHaveLength(MAX_INLINE_TAGS);
  });
});
