import { describe, expect, it } from "vitest";
import { editorSchema, markdownToProsemirror, prosemirrorToMarkdown } from "../index";

// AC14: `[name](attachment:<id>)` alone in a paragraph is a `fileBlock`; inside text it is a link.
const ID = "0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b";

const parse = (markdown: string) => markdownToProsemirror(markdown).content.content ?? [];
const write = (content: unknown[]) =>
  prosemirrorToMarkdown({ frontmatter: null, content: { type: "doc", content } as never });

describe("fileBlock in the Markdown dialect", () => {
  it("reads a paragraph that holds only an attachment link as a fileBlock", () => {
    expect(parse(`[demo.mp4](attachment:${ID})\n`)).toEqual([
      { type: "fileBlock", attrs: { src: `attachment:${ID}`, name: "demo.mp4" } },
    ]);
  });

  it("round-trips the block, between other blocks", () => {
    const markdown = `Before\n\n[demo.mp4](attachment:${ID})\n\nAfter\n`;
    const content = parse(markdown);
    expect(content.map((node) => node.type)).toEqual(["paragraph", "fileBlock", "paragraph"]);
    expect(write(content)).toBe(markdown);
  });

  it("writes the block as a paragraph with one link", () => {
    expect(
      write([{ type: "fileBlock", attrs: { src: `attachment:${ID}`, name: "report.pdf" } }]),
    ).toBe(`[report.pdf](attachment:${ID})\n`);
  });

  it("writes a file name when the block has none, so the file is not orphaned", () => {
    expect(write([{ type: "fileBlock", attrs: { src: `attachment:${ID}`, name: "" } }])).toBe(
      `[File](attachment:${ID})\n`,
    );
  });

  it("keeps a name with brackets and markup characters", () => {
    const node = { type: "fileBlock", attrs: { src: `attachment:${ID}`, name: "a [b] *c*_d.mov" } };
    expect(parse(write([node]))).toEqual([node]);
  });

  it("keeps a link inside text a link", () => {
    const [paragraph] = parse(`See [demo.mp4](attachment:${ID}) here\n`);
    expect(paragraph?.type).toBe("paragraph");
    expect(paragraph?.content?.map((node) => node.type)).toEqual(["text", "text", "text"]);
    expect(paragraph?.content?.[1]?.marks?.[0]).toMatchObject({ type: "link" });
  });

  it("keeps a lone link with other content, a title or formatting a link", () => {
    for (const markdown of [
      `[demo.mp4](attachment:${ID}) and more\n`,
      `[demo.mp4](attachment:${ID} "title")\n`,
      `[**demo**](attachment:${ID})\n`,
      `[demo.mp4](https://example.com/demo.mp4)\n`,
    ]) {
      expect(parse(markdown)[0]?.type, markdown).toBe("paragraph");
    }
  });

  it("is a block the editor schema accepts after a paragraph and in a quote", () => {
    const node = editorSchema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "paragraph" },
        { type: "fileBlock", attrs: { src: `attachment:${ID}`, name: "a.pdf" } },
        {
          type: "blockquote",
          content: [{ type: "fileBlock", attrs: { src: `attachment:${ID}`, name: "b.pdf" } }],
        },
      ],
    });
    expect(() => node.check()).not.toThrow();
  });

  it("stays a plain paragraph where a file block cannot sit", () => {
    // A list item opens with a paragraph, and a callout holds no file block.
    const [list] = parse(`- [a.mp4](attachment:${ID})\n`);
    expect(list?.content?.[0]?.content?.[0]?.type).toBe("paragraph");
    const [callout] = parse(`> [!NOTE]\n> [a.mp4](attachment:${ID})\n`);
    expect(callout?.content?.[0]?.type).toBe("paragraph");
    const doc = editorSchema.nodeFromJSON({ type: "doc", content: [list, callout] });
    expect(() => doc.check()).not.toThrow();
  });
});
