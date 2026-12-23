import { cleanup, render } from "@testing-library/react";
import { editorExtensions, markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { StampedLine, STAMP_ATTRIBUTE } from "./editor-stamped-line";
import { mockLayout } from "./editor-test-helpers";

beforeAll(mockLayout);
afterEach(cleanup);

const code = (text: string) => ({ type: "text", text, marks: [{ type: "code" }] });
const plain = (text: string) => ({ type: "text", text });
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });

let editorRef: Editor | null = null;
function Harness({ content }: { content: unknown }) {
  const editor = useEditor({
    extensions: [...editorExtensions, StampedLine],
    content: content as never,
    immediatelyRender: true,
  });
  editorRef = editor;
  return <EditorContent editor={editor} />;
}

const stamps = (container: HTMLElement) => container.querySelectorAll(`[${STAMP_ATTRIBUTE}]`);

describe("a stamped line", () => {
  it("paints the opening time of a line, and only that", () => {
    const { container } = render(
      <Harness
        content={{
          type: "doc",
          content: [
            paragraph(code("00:52"), plain(" Tray controls wait.")),
            paragraph(plain("Run "), code("00:10"), plain(" later")),
            paragraph(code("npm test"), plain(" first")),
            paragraph(code("01:26")),
            paragraph(code("01:26"), code("x")),
          ],
        }}
      />,
    );
    expect(Array.from(stamps(container)).map((node) => node.textContent)).toEqual(["00:52"]);
    expect(stamps(container)[0]?.parentElement?.tagName).toBe("CODE");
  });

  it("leaves a heading that opens with a time alone", () => {
    const { container } = render(
      <Harness
        content={{
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 2 }, content: [code("09:30"), plain(" Standup")] },
          ],
        }}
      />,
    );
    expect(stamps(container)).toHaveLength(0);
  });

  it("follows an edit of the line", () => {
    const { container } = render(
      <Harness content={{ type: "doc", content: [paragraph(plain("note"))] }} />,
    );
    expect(stamps(container)).toHaveLength(0);
    editorRef!.commands.setContent({
      type: "doc",
      content: [paragraph(code("75:03"), plain(" long meeting"))],
    } as never);
    expect(Array.from(stamps(container)).map((node) => node.textContent)).toEqual(["75:03"]);
  });

  it("is plain readable Markdown and comes back as the same line", () => {
    const doc = {
      frontmatter: null,
      content: { type: "doc", content: [paragraph(code("00:52"), plain(" Tray controls wait."))] },
    };
    const markdown = prosemirrorToMarkdown(doc as never);
    expect(markdown.trim()).toBe("`00:52` Tray controls wait.");
    const back = markdownToProsemirror(markdown);
    expect(back.content.content?.[0]?.content).toEqual(doc.content.content[0]?.content);
  });
});
