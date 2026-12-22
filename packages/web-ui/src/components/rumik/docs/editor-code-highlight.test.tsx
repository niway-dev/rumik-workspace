import { editorExtensions, prosemirrorToMarkdown } from "@rumik/markdown";
import { fireEvent } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CODE_LANGUAGES, CodeBlockSnippet } from "./editor-code-block";
import { CodeBlockHighlight, HIGHLIGHT_LANGUAGES } from "./editor-code-highlight";
import { mockLayout, press } from "./editor-test-helpers";

beforeAll(mockLayout);

const mounted: Array<{ editor: Editor; element: HTMLElement }> = [];
afterEach(() => {
  for (const { editor, element } of mounted.splice(0)) {
    if (!editor.isDestroyed) editor.destroy();
    element.remove();
  }
});

const codeDoc = (language: string | null, code: string) => ({
  type: "doc",
  content: [{ type: "codeBlock", attrs: { language }, content: [{ type: "text", text: code }] }],
});

function make(content: object, highlight = true) {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: highlight
      ? [...editorExtensions, CodeBlockSnippet, CodeBlockHighlight]
      : [...editorExtensions, CodeBlockSnippet],
    content,
  });
  mounted.push({ editor, element });
  return { editor, element };
}

const selectLanguage = (root: ParentNode) =>
  root.querySelector<HTMLSelectElement>('select[aria-label="Code language"]')!;

function selectCode(editor: Editor, from: number, to = from): void {
  const { tr } = editor.state;
  tr.setSelection(TextSelection.create(tr.doc, from, to));
  editor.view.dispatch(tr);
}

describe("lowlight syntax highlighting", () => {
  it("paints hljs decorations over the code block text without changing the document", () => {
    const withHighlight = make(codeDoc("ts", "const value = 42;"));
    const plain = make(codeDoc("ts", "const value = 42;"), false);

    expect(withHighlight.element.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(withHighlight.element.querySelector(".hljs-number")?.textContent).toBe("42");
    expect(withHighlight.element.querySelector("code")?.textContent).toBe("const value = 42;");

    expect(withHighlight.editor.getJSON()).toEqual(plain.editor.getJSON());
    expect(
      prosemirrorToMarkdown({
        frontmatter: null,
        content: withHighlight.editor.getJSON(),
      }),
    ).toBe(
      prosemirrorToMarkdown({
        frontmatter: null,
        content: plain.editor.getJSON(),
      }),
    );
  });

  it("leaves an unknown or plain language unhighlighted and keeps its attribute", () => {
    for (const language of ["zig", "ruby"]) {
      const { editor, element } = make(codeDoc(language, "const value = 42;"));
      expect(element.querySelector('[class*="hljs-"]')).toBeNull();
      expect(element.querySelector("code")?.textContent).toBe("const value = 42;");
      expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language });
    }

    const { editor, element } = make(codeDoc(null, "const value = 42;"));
    expect(element.querySelector('[class*="hljs-"]')).toBeNull();
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: null });
  });

  it("updates the decorations when the language changes", () => {
    const { editor, element } = make(codeDoc("bash", "const value = 42;"));
    expect(element.querySelector(".hljs-keyword")).toBeNull();

    fireEvent.change(selectLanguage(element), { target: { value: "ts" } });
    expect(element.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(element.querySelector(".hljs-number")?.textContent).toBe("42");

    fireEvent.change(selectLanguage(element), { target: { value: "plain" } });
    expect(element.querySelector('[class*="hljs-"]')).toBeNull();
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: null });
  });

  it("uses the same single language catalog for highlighting and the selector", () => {
    expect(CODE_LANGUAGES).toBe(HIGHLIGHT_LANGUAGES);
    expect(HIGHLIGHT_LANGUAGES).toHaveLength(18);
    expect(HIGHLIGHT_LANGUAGES).toEqual(
      expect.arrayContaining([
        "bash",
        "sh",
        "ts",
        "tsx",
        "js",
        "jsx",
        "json",
        "sql",
        "md",
        "python",
        "rust",
        "go",
        "css",
        "html",
        "yaml",
        "diff",
        "graphql",
        "plain",
      ]),
    );
  });
});

describe("Tab and Shift+Tab in a code block", () => {
  it("indents the current line at the caret and keeps the editor focused", () => {
    const { editor } = make(codeDoc("ts", "const a = 1;\nlet b = 2;"));
    editor.view.focus();
    selectCode(editor, 4);
    expect(press(editor, "Tab")).toBe(true);
    expect(editor.state.doc.textContent).toBe("  const a = 1;\nlet b = 2;");
    expect(editor.state.selection.from).toBe(6);
    expect(editor.state.selection.$from.parent.type.name).toBe("codeBlock");
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("indents and outdents every touched line of a multi-line selection", () => {
    const { editor } = make(codeDoc("ts", "a\nb"));
    selectCode(editor, 1, 4);
    expect(press(editor, "Tab")).toBe(true);
    expect(editor.state.doc.textContent).toBe("  a\n  b");
    expect(editor.state.selection.$from.parent.type.name).toBe("codeBlock");

    const blockEnd = editor.state.doc.firstChild!.nodeSize - 1;
    selectCode(editor, 1, blockEnd);
    expect(press(editor, "Tab", { shift: true })).toBe(true);
    expect(editor.state.doc.textContent).toBe("a\nb");
  });

  it("outdents at most two leading spaces and consumes the key at column zero", () => {
    const { editor } = make(codeDoc("ts", "    one\nnoindent"));
    selectCode(editor, 3);
    expect(press(editor, "Tab", { shift: true })).toBe(true);
    expect(editor.state.doc.textContent).toBe("  one\nnoindent");

    const secondLine = editor.state.doc.textContent.indexOf("noindent") + 2;
    selectCode(editor, secondLine);
    expect(press(editor, "Tab", { shift: true })).toBe(true);
    expect(editor.state.doc.textContent).toBe("  one\nnoindent");
  });

  it("does not take Tab outside a code block", () => {
    const { editor } = make({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
    });
    selectCode(editor, 2);
    expect(press(editor, "Tab")).toBe(false);
    expect(editor.state.doc.textContent).toBe("hello");
  });
});
