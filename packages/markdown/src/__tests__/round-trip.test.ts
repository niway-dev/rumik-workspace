import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JSONContent } from "@tiptap/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { editorSchema, markdownToProsemirror, prosemirrorToMarkdown } from "../index";
import { documentArbitrary, normalize } from "./arbitraries";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixtureNames = readdirSync(fixturesDir)
  .filter((name) => name.endsWith(".md"))
  .sort();

/**
 * The node and mark names each fixture must produce. They keep the round trip from passing
 * vacuously (a fixture that parses to plain paragraphs would round-trip too) and tie every row
 * of the schema table to the file that covers it.
 */
const covers: Record<string, readonly string[]> = {
  "headings-paragraphs.md": ["heading", "paragraph", "hardBreak"],
  "lists.md": ["bulletList", "orderedList", "listItem"],
  "task-list.md": ["taskList", "taskItem"],
  "blockquote.md": ["blockquote", "bulletList"],
  "callout.md": ["callout"],
  "code-block.md": ["codeBlock"],
  "horizontal-rule.md": ["horizontalRule"],
  "table.md": ["table", "tableRow", "tableHeader", "tableCell"],
  "image.md": ["image"],
  "wiki-link.md": ["wikiLink", "table"],
  "marks.md": ["bold", "italic", "strike", "code", "link"],
  "frontmatter.md": ["paragraph"],
  "escaping.md": ["paragraph"],
};

/** Every node and mark type name found anywhere in a ProseMirror JSON tree. */
function typesIn(node: JSONContent, found = new Set<string>()): Set<string> {
  if (node.type) found.add(node.type);
  for (const mark of node.marks ?? []) found.add(mark.type);
  for (const child of node.content ?? []) typesIn(child, found);
  return found;
}

function textIn(node: JSONContent): string {
  return (node.text ?? "") + (node.content ?? []).map(textIn).join("");
}

describe("fixtures", () => {
  it("has a fixture for every row of the schema table and no uncovered file", () => {
    expect(fixtureNames).toEqual(Object.keys(covers).sort());
  });
});

describe("markdown round trip", () => {
  it.each(fixtureNames)("file direction round-trips %s", (name) => {
    const md = readFileSync(join(fixturesDir, name), "utf8");

    const j1 = markdownToProsemirror(md);
    const md2 = prosemirrorToMarkdown(j1);
    const j2 = markdownToProsemirror(md2);

    // The fixtures are written in the serializer's canonical form.
    expect(md2).toBe(md);
    expect(j2).toEqual(j1);
    expect(prosemirrorToMarkdown(j2)).toBe(md2);

    // The document is valid for the editor schema, not just stable.
    expect(() => editorSchema.nodeFromJSON(j1.content).check()).not.toThrow();

    const found = typesIn(j1.content);
    for (const type of covers[name] ?? []) expect(found, `${name} lacks ${type}`).toContain(type);
  });

  it("keeps the frontmatter as the raw YAML string", () => {
    const doc = markdownToProsemirror(readFileSync(join(fixturesDir, "frontmatter.md"), "utf8"));
    expect(doc.frontmatter).toBe("title: A document\nid: doc-1");
  });

  it("keeps escaped brackets and lowercase keys as plain text", () => {
    const doc = markdownToProsemirror(readFileSync(join(fixturesDir, "escaping.md"), "utf8"));
    expect(typesIn(doc.content).has("wikiLink")).toBe(false);
    expect(textIn(doc.content)).toContain("*not bold*");
    expect(textIn(doc.content)).toContain("[[rmk-1]]");
  });

  it("editor direction round-trips arbitrary documents", () => {
    fc.assert(
      fc.property(documentArbitrary, (doc) => {
        const back = markdownToProsemirror(prosemirrorToMarkdown(doc));
        expect(normalize(back.content)).toEqual(normalize(doc.content));
      }),
      { numRuns: 500 },
    );
  });

  // Round-trip failures the property found in the converters, kept as small cases.
  it.each([
    ["an ordered list that does not start at 1 after a paragraph", "- a\n\n  2. b\n"],
    ["a strike-through that closes after punctuation before a letter", "~~a)~~&#x61;\n"],
    ["a leading rule with no closing frontmatter fence", "---\n\n- a\n"],
  ])("keeps %s", (_name, md) => {
    const first = markdownToProsemirror(md);
    const again = markdownToProsemirror(prosemirrorToMarkdown(first));
    expect(normalize(again.content)).toEqual(normalize(first.content));
  });
});
