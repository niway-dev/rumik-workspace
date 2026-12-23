import { DOCS_TOUR_MARKDOWN } from "@rumik/domain/docs";
import { editorExtensions, markdownToProsemirror } from "@rumik/markdown";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { EditorContent, useEditor, type Editor, type JSONContent } from "@tiptap/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DocsInteractions } from "./editor-interactions";
import {
  createCommandProvider,
  EditorSuggestionPopup,
  useEditorSuggestions,
} from "./editor-suggestions";
import { blocks, createEditor, destroyEditors, mockLayout, typeText } from "./editor-test-helpers";
import { roundTrip } from "./markdown-round-trip-test-kit";

const tour = () => markdownToProsemirror(DOCS_TOUR_MARKDOWN).content;
const lines = (item: JSONContent) =>
  (item.content?.[0]?.content ?? []).map((node) => node.text ?? node.type);

beforeAll(mockLayout);
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  destroyEditors();
  vi.restoreAllMocks();
});

describe("the tour body", () => {
  it("opens with the intro and four unticked boxes", () => {
    const editor = createEditor(tour().content);
    const [intro, list, ...rest] = blocks(editor);
    expect(intro?.type).toBe("paragraph");
    expect(list?.type).toBe("taskList");
    expect(rest.filter((node) => node.type !== "paragraph" || node.content)).toEqual([]);
    expect(list?.content?.map((item) => [item.type, item.attrs?.checked])).toEqual(
      Array.from({ length: 4 }, () => ["taskItem", false]),
    );
    expect(list?.content?.map((item) => lines(item)[0])).toEqual([
      "Add a block",
      "Link the work",
      "Notice the amber",
      "Find the Scope menu",
    ]);
  });

  it("is what the editor saves back as Markdown", () => {
    const editor = createEditor(tour().content);
    const [held, reopened] = roundTrip(editor);
    expect(reopened).toEqual(held);
  });
});

let editorRef: Editor | null = null;

function Harness() {
  const editor = useEditor({
    extensions: [...editorExtensions, DocsInteractions],
    content: tour(),
    immediatelyRender: true,
  });
  editorRef = editor;
  const menu = useEditorSuggestions(editor, [createCommandProvider()]);
  return (
    <>
      <EditorContent editor={editor} />
      <EditorSuggestionPopup menu={menu} />
    </>
  );
}

describe("what the tour says about /", () => {
  it("offers headings, to-dos, code and tables on an empty line under the boxes", () => {
    render(<Harness />);
    const editor = editorRef!;
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size, { type: "paragraph" });
      editor.commands.focus("end");
      typeText(editor, "/");
    });
    const list = screen.getByRole("listbox", { name: "Commands" });
    for (const name of ["Heading 1", "To-do list", "Code block", "Table"]) {
      expect(within(list).getByText(name, { exact: true })).toBeInTheDocument();
    }
    editorRef = null;
  });
});
