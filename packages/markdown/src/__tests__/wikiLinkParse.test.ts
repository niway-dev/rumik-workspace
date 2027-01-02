import type { Root } from "mdast";
import { unified } from "unified";
import { describe, expect, it } from "vitest";
import { MAX_IMPORT_BYTES } from "../import-file";
import { remarkWikiLink } from "../remark-wiki-link";

const paragraphOf = (value: string): Root => ({
  type: "root",
  children: [{ type: "paragraph", children: [{ type: "text", value }] }],
});

function inline(value: string) {
  const tree = unified().use(remarkWikiLink).runSync(paragraphOf(value));
  const [paragraph] = tree.children;
  return paragraph?.type === "paragraph" ? paragraph.children : [];
}

const links = (value: string) =>
  inline(value).flatMap((node) =>
    node.type === "wikiLink" ? [{ key: node.key, label: node.label }] : [],
  );

describe("remarkWikiLink", () => {
  it("reads a file at the import cap full of unclosed links without freezing", () => {
    const value = "[[a|".repeat(MAX_IMPORT_BYTES / 4);
    const started = performance.now();
    const nodes = inline(value);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(nodes).toEqual([{ type: "text", value }]);
  }, 120_000);

  it("keeps a single bracket inside a label", () => {
    expect(links("[[DOC-1|see [draft]] and [[DOC-2|[x]] and [[DOC-3|a[]]")).toEqual([
      { key: "DOC-1", label: "see [draft" },
      { key: "DOC-2", label: "[x" },
      { key: "DOC-3", label: "a[" },
    ]);
  });

  it("reads a long label", () => {
    const label = "word [ ".repeat(MAX_IMPORT_BYTES / 7);
    expect(links(`[[DOC-1|${label}]]`)).toEqual([{ key: "DOC-1", label }]);
  });

  it("does not let an unclosed label swallow the next link", () => {
    expect(links("[[DOC-1|open [[DOC-2]]")).toEqual([{ key: "DOC-2", label: null }]);
    expect(links("[[DOC-1|]]")).toEqual([]);
  });
});
