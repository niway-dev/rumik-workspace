import { markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import { describe, expect, it } from "vitest";
import {
  buildTagCatalog,
  extractInlineTags,
  filterDocsByTag,
  mergeDocTags,
  scanTags,
  suggestTags,
  tagKey,
  visibleTagRows,
  type TagDocRow,
} from "./doc-tags";

const p = (...content: unknown[]) => ({ type: "paragraph", content });
const t = (text: string, marks?: string[]) => ({
  type: "text",
  text,
  ...(marks ? { marks: marks.map((type) => ({ type })) } : {}),
});
const doc = (...content: unknown[]) => ({ type: "doc", content });
const tags = (body: unknown) => extractInlineTags(body).map((entry) => entry.tag);

describe("scanTags", () => {
  it("reads tags after whitespace and at the start, with Unicode, digits, hyphens and underscores", () => {
    const text = "#launch review #año-2 #q3_plan and #ñandú";
    expect(scanTags(text).map((match) => match.tag)).toEqual([
      "launch",
      "año-2",
      "q3_plan",
      "ñandú",
    ]);
  });

  it("returns offsets that point at the hash and one past the last character", () => {
    const [match] = scanTags("go #now.");
    expect(match).toEqual({ start: 3, end: 7, tag: "now" });
  });

  it.each([
    ["a mid-word hash", "C#sharp and a#b"],
    ["an email or URL fragment", "mail me@x.io or https://x.dev/#top"],
    ["escaped text", "\\#launch"],
    ["a color", "paint #ff00aa and #FF00AA00"],
    ["an issue-like number", "see #123 and #2026"],
    ["a heading marker", "## Plan"],
    ["a lone hash", "# and # "],
    ["a tag glued to another trigger", "#a#b #c/d #e@f #g\\h"],
    ["a hash after an atom or code placeholder", "￼#x"],
    ["a start that is not a letter or digit", "#-x #_y"],
  ])("ignores %s", (_name, text) => {
    expect(scanTags(text)).toEqual([]);
  });

  it("keeps an all-letter word that happens to be hex", () => {
    expect(scanTags("#facade #decade").map((match) => match.tag)).toEqual(["facade", "decade"]);
  });

  it("accepts a numeric-only tag only when the host opts in", () => {
    expect(scanTags("#2026", { allowNumericTags: true }).map((match) => match.tag)).toEqual([
      "2026",
    ]);
  });

  it("rejects a tag longer than the menu allows", () => {
    expect(scanTags(`#${"a".repeat(61)}`)).toEqual([]);
    expect(scanTags(`#${"a".repeat(60)}`)).toHaveLength(1);
  });
});

describe("extractInlineTags", () => {
  it("removes duplicates across paragraphs case-insensitively, keeping the first spelling", () => {
    const body = doc(p(t("Ship #Launch")), p(t("again #launch and #LAUNCH")), p(t("#other")));
    expect(extractInlineTags(body)).toEqual([
      { tag: "Launch", key: "launch", count: 3 },
      { tag: "other", key: "other", count: 1 },
    ]);
  });

  it("joins text split by marks and reads tags in headings and nested blocks", () => {
    const body = doc(
      { type: "heading", attrs: { level: 2 }, content: [t("Plan #q"), t("3", ["bold"])] },
      { type: "bulletList", content: [{ type: "listItem", content: [p(t("item #deep"))] }] },
    );
    expect(tags(body)).toEqual(["q3", "deep"]);
  });

  it("skips code, links, code blocks, wiki links and images", () => {
    const body = doc(
      p(t("#in-code", ["code"]), t(" "), t("#in-link", ["link"]), t(" #kept")),
      { type: "codeBlock", content: [t("#in-block")] },
      p({ type: "wikiLink", attrs: { key: "DOC-1" } }, t("#glued")),
      p(t("x "), { type: "image", attrs: { src: "https://x.dev/a.png" } }, t("#glued2")),
    );
    expect(tags(body)).toEqual(["kept"]);
  });

  it("does not let a code span make the text after it a tag", () => {
    expect(tags(doc(p(t("`x`", ["code"]), t("#glued"))))).toEqual([]);
  });

  it("treats a soft break as whitespace", () => {
    expect(tags(doc(p(t("one"), { type: "hardBreak" }, t("#two"))))).toEqual(["two"]);
  });

  it("never throws on a damaged body", () => {
    expect(extractInlineTags(null)).toEqual([]);
    expect(
      extractInlineTags({
        type: "doc",
        content: [null, 4, { type: "paragraph", content: [{ type: "text" }] }],
      }),
    ).toEqual([]);
    let deep: Record<string, unknown> = { type: "paragraph", content: [t("#bottom")] };
    for (let i = 0; i < 200; i++) deep = { type: "blockquote", content: [deep] };
    expect(extractInlineTags(deep)).toEqual([]);
  });

  it("survives a Markdown export and import of the body", () => {
    const body = doc(
      p(t("#launch is first")),
      p(t("then email a@b.co and #Second")),
      p(t("\\#literal")),
    );
    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: body } as never);
    const back = markdownToProsemirror(markdown).content;
    expect(markdown).toContain("#launch");
    expect(tags(back)).toEqual(tags(body));
  });
});

describe("mergeDocTags", () => {
  it("unions manual and inline tags without writing either list", () => {
    const manual = Object.freeze(["Alpha", "#beta"]);
    const inline = Object.freeze([{ tag: "ALPHA", key: "alpha", count: 2 }, "gamma"]);
    expect(mergeDocTags(manual, inline)).toEqual([
      { tag: "Alpha", key: "alpha", manual: true, inline: true },
      { tag: "beta", key: "beta", manual: true, inline: false },
      { tag: "gamma", key: "gamma", manual: false, inline: true },
    ]);
  });

  it("drops only the derived tag when its last occurrence goes", () => {
    const manual = ["launch"];
    const withText = mergeDocTags(manual, extractInlineTags(doc(p(t("a #launch #extra")))));
    const without = mergeDocTags(manual, extractInlineTags(doc(p(t("a")))));
    expect(withText.map((entry) => entry.key)).toEqual(["launch", "extra"]);
    expect(without).toEqual([{ tag: "launch", key: "launch", manual: true, inline: false }]);
  });
});

describe("catalog, visibility and filter", () => {
  const rows: TagDocRow[] = [
    { id: "a", tags: ["Launch"], inlineTags: ["launch", "plan"] },
    { id: "b", tags: [], inlineTags: ["Launch"] },
    { id: "private", tags: ["secret"], inlineTags: ["secret"] },
    { id: "gone", tags: ["old"], archivedAt: 1 },
  ];
  const canRead = (row: TagDocRow) => row.id !== "private";

  it("counts each visible doc once per tag, merging spellings case-insensitively", () => {
    const catalog = buildTagCatalog({ docs: rows, canRead });
    expect(catalog).toEqual([
      { tag: "Launch", key: "launch", docCount: 2, manual: true, inline: true },
      { tag: "plan", key: "plan", docCount: 1, manual: false, inline: true },
    ]);
  });

  it("never reveals a tag that only an unreadable or archived doc carries", () => {
    const keys = buildTagCatalog({ docs: rows, canRead }).map((entry) => entry.key);
    expect(keys).not.toContain("secret");
    expect(keys).not.toContain("old");
    expect(visibleTagRows({ docs: rows, canRead }).map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("uses the live inline tags of the open doc instead of its saved ones, only if it is visible", () => {
    const sources = { docs: rows, canRead, current: { docId: "a", inlineTags: ["fresh"] } };
    expect(
      buildTagCatalog(sources)
        .map((entry) => entry.key)
        .sort(),
    ).toEqual(["fresh", "launch"]);
    const hidden = { docs: rows, canRead, current: { docId: "private", inlineTags: ["leak"] } };
    expect(buildTagCatalog(hidden).map((entry) => entry.key)).not.toContain("leak");
  });

  it("filters readable docs by either origin, ignoring case and a leading hash", () => {
    expect(filterDocsByTag({ docs: rows, canRead }, "#LAUNCH").map((row) => row.id)).toEqual([
      "a",
      "b",
    ]);
    expect(filterDocsByTag({ docs: rows, canRead }, "secret")).toEqual([]);
    expect(filterDocsByTag({ docs: rows, canRead }, "")).toEqual([]);
  });

  it("picks the most common spelling, a manual one on a tie", () => {
    const catalog = buildTagCatalog({
      docs: [
        { id: "1", tags: [], inlineTags: ["Beta"] },
        { id: "2", tags: ["beta"] },
      ],
    });
    expect(catalog[0]?.tag).toBe("beta");
  });
});

describe("suggestTags", () => {
  const catalog = buildTagCatalog({
    docs: [
      { id: "1", tags: ["launch", "café"], inlineTags: ["relaunch"] },
      { id: "2", tags: ["launch"] },
    ],
  });

  it("offers prefix matches before substring matches, then an explicit new value", () => {
    expect(suggestTags(catalog, "lau")).toEqual([
      { kind: "existing", entry: expect.objectContaining({ key: "launch" }) },
      { kind: "existing", entry: expect.objectContaining({ key: "relaunch" }) },
      { kind: "new", tag: "lau" },
    ]);
  });

  it("offers no new value when an existing tag has the same name in another case", () => {
    const result = suggestTags(catalog, "LAUNCH");
    expect(result.some((entry) => entry.kind === "new")).toBe(false);
    expect(result[0]).toEqual({
      kind: "existing",
      entry: expect.objectContaining({ tag: "launch" }),
    });
  });

  it("matches without accents and offers nothing new for an ineligible query", () => {
    expect(suggestTags(catalog, "cafe")[0]).toEqual({
      kind: "existing",
      entry: expect.objectContaining({ tag: "café" }),
    });
    expect(suggestTags(catalog, "ff00aa").some((entry) => entry.kind === "new")).toBe(false);
    expect(suggestTags(catalog, "")).toEqual([]);
  });

  it("limits existing tags", () => {
    const many = buildTagCatalog({
      docs: [{ id: "1", tags: Array.from({ length: 20 }, (_, i) => `tag${i}`) }],
    });
    expect(
      suggestTags(many, "tag", { limit: 3 }).filter((s) => s.kind === "existing"),
    ).toHaveLength(3);
  });
});

describe("tagKey", () => {
  it("composes, lowers and strips the hash", () => {
    expect(tagKey("#Café")).toBe(tagKey("café"));
  });
});
