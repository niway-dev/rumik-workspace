import { describe, expect, it } from "vitest";
import { extractWikiLinks } from "../links";

const doc = (...content: unknown[]) => ({ type: "doc", content });
const para = (...content: unknown[]) => ({ type: "paragraph", content });
const link = (key: string, kind?: "ghost") => ({
  type: "wikiLink",
  attrs: { key, label: null, ...(kind ? { kind } : {}) },
});

describe("extractWikiLinks", () => {
  it("returns issue/doc keys and ghost titles, deduplicated, in document order", () => {
    const body = doc(
      para(link("RMK-1"), { type: "text", text: " x " }, link("DOC-2")),
      {
        type: "bulletList",
        content: [{ type: "listItem", content: [para(link("Later", "ghost"))] }],
      },
      para(link("RMK-1"), link("later", "ghost")),
    );
    expect(extractWikiLinks(body)).toEqual([
      { kind: "key", key: "RMK-1" },
      { kind: "key", key: "DOC-2" },
      { kind: "ghost", key: "Later" },
      { kind: "ghost", key: "later" },
    ]);
  });

  it("keeps a non-empty alias label and drops an empty one", () => {
    const aliased = { type: "wikiLink", attrs: { key: "DOC-1", label: "Alias" } };
    const empty = { type: "wikiLink", attrs: { key: "DOC-2", label: "" } };
    expect(extractWikiLinks(doc(para(aliased, empty)))).toEqual([
      { kind: "key", key: "DOC-1", label: "Alias" },
      { kind: "key", key: "DOC-2" },
    ]);
  });

  it("returns nothing for a body without links and tolerates junk", () => {
    expect(extractWikiLinks(doc(para({ type: "text", text: "plain" })))).toEqual([]);
    expect(extractWikiLinks(null)).toEqual([]);
    expect(extractWikiLinks({ type: "doc" })).toEqual([]);
    expect(extractWikiLinks(doc(para({ type: "wikiLink", attrs: { key: 5 } })))).toEqual([]);
  });
});
