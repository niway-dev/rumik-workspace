import { createEditorExtensions, prosemirrorToMarkdown } from "@rumik/markdown";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CODE_LANGUAGES, codeBlockNodeView } from "./editor-code-block";
import {
  CODE_LANGUAGE_CATALOG,
  CodeBlockHighlight,
  HIGHLIGHT_LANGUAGES,
} from "./editor-code-highlight";
import { mockLayout, press } from "./editor-test-helpers";

const lowlightCalls = vi.hoisted(() => [] as string[]);
const registered = vi.hoisted(() => ({}) as Record<string, unknown>);

vi.mock("lowlight", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lowlight")>();
  return {
    ...actual,
    createLowlight: (grammars?: Parameters<typeof actual.createLowlight>[0]) => {
      Object.assign(registered, grammars);
      const instance = actual.createLowlight(grammars);
      return {
        ...instance,
        highlight: (
          language: string,
          value: string,
          options?: Parameters<typeof instance.highlight>[2],
        ) => {
          lowlightCalls.push(language);
          return instance.highlight(language, value, options);
        },
      };
    },
  };
});

beforeAll(mockLayout);

const mounted: Editor[] = [];
afterEach(() => {
  for (const editor of mounted.splice(0)) {
    if (!editor.isDestroyed) editor.destroy();
  }
  cleanup();
});

const codeDoc = (language: string | null, code: string) => ({
  type: "doc",
  content: [{ type: "codeBlock", attrs: { language }, content: [{ type: "text", text: code }] }],
});

let editorRef: Editor | null = null;

const codeBlockExtensions = createEditorExtensions({ codeBlockView: codeBlockNodeView });

function HighlightHarness({ content, highlight }: { content: object; highlight: boolean }) {
  const editor = useEditor({
    extensions: highlight ? [...codeBlockExtensions, CodeBlockHighlight] : codeBlockExtensions,
    content,
    immediatelyRender: true,
  });
  editorRef = editor;
  return <EditorContent editor={editor} />;
}

async function make(content: object, highlight = true) {
  const view = render(<HighlightHarness content={content} highlight={highlight} />);
  await act(async () => {
    await Promise.resolve();
  });
  const editor = editorRef!;
  mounted.push(editor);
  return { editor, element: view.container };
}

const languageTrigger = (root: ParentNode) =>
  within(root as HTMLElement).getByRole("combobox", { name: /^Code language:/ });

async function chooseLanguage(root: ParentNode, label: string) {
  const user = userEvent.setup();
  await user.click(languageTrigger(root));
  await user.click(await screen.findByRole("option", { name: label }));
}

function selectCode(editor: Editor, from: number, to = from): void {
  const { tr } = editor.state;
  tr.setSelection(TextSelection.create(tr.doc, from, to));
  editor.view.dispatch(tr);
}

const HIGHLIGHT_SAMPLES: Record<string, string> = {
  bash: 'if [ -f foo ]; then echo "hi"; fi',
  sh: 'if [ -f foo ]; then echo "hi"; fi',
  zsh: 'if [ -f foo ]; then echo "hi"; fi',
  ts: "const value: number = 42;",
  tsx: "const element = <div>{42}</div>;",
  js: "const value = 42;",
  jsx: "const element = <div>{42}</div>;",
  json: '{"key": 42}',
  sql: "SELECT * FROM users WHERE id = 42;",
  md: "# Heading\n\n**bold**",
  python: "def greet(name):\n    return name",
  rust: "fn main() { let value = 42; }",
  go: "package main\nfunc main() { value := 42 }",
  css: "body { color: red; }",
  html: '<div class="x">hi</div>',
  yaml: "key: value\ncount: 42",
  diff: "+ added\n- removed",
  graphql: "query { user { id } }",
};

describe("lowlight syntax highlighting", () => {
  it("paints hljs decorations over the code block text without changing the document", async () => {
    const withHighlight = await make(codeDoc("ts", "const value = 42;"));
    const plain = await make(codeDoc("ts", "const value = 42;"), false);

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

  it("leaves an unknown or plain language unhighlighted and keeps it selectable and unchanged", async () => {
    const user = userEvent.setup();
    for (const language of ["zig", "ruby", "plain"]) {
      const { editor, element } = await make(codeDoc(language, "const value = 42;"));
      expect(element.querySelector('[class*="hljs-"]')).toBeNull();
      expect(element.querySelector("code")?.textContent).toBe("const value = 42;");
      const trigger = languageTrigger(element);
      expect(trigger).toHaveTextContent(language === "plain" ? "Plain text" : language);
      await user.click(trigger);
      await waitFor(() =>
        expect(
          [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
            (option) => option.textContent,
          ),
        ).toContain(language === "plain" ? "Plain text" : language),
      );
      await user.keyboard("{Escape}");
      expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language });
    }

    const { editor, element } = await make(codeDoc(null, "const value = 42;"));
    expect(element.querySelector('[class*="hljs-"]')).toBeNull();
    expect(languageTrigger(element)).toHaveTextContent("Plain text");
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: null });
  });

  it("resolves every non-plain catalog language to a grammar that produces decorations", async () => {
    for (const entry of CODE_LANGUAGE_CATALOG) {
      if (entry.id === "plain") continue;
      lowlightCalls.length = 0;
      const sample = HIGHLIGHT_SAMPLES[entry.id];
      expect(sample, `missing sample for ${entry.id}`).toBeDefined();
      const { element } = await make(codeDoc(entry.id, sample!));
      expect(lowlightCalls, entry.id).toContain(entry.id);
      expect(element.querySelector('[class*="hljs-"]'), entry.id).not.toBeNull();
    }
  });

  it("registers only the 14 catalog grammars, each alias sharing its language", async () => {
    const grammars: Record<string, unknown> = {
      bash,
      sh: bash,
      zsh: bash,
      ts: typescript,
      tsx: typescript,
      js: javascript,
      jsx: javascript,
      json,
      sql,
      md: markdown,
      python,
      rust,
      go,
      css,
      html: xml,
      yaml,
      diff,
      graphql,
    };
    expect(Object.keys(registered).sort()).toEqual(Object.keys(grammars).sort());
    for (const [id, grammar] of Object.entries(grammars)) expect(registered[id], id).toBe(grammar);
    expect(new Set(Object.values(registered)).size).toBe(14);
  });

  it("highlights an ordinary sh script without requiring a shell prompt", async () => {
    const { editor, element } = await make(codeDoc("sh", 'if [ -f foo ]; then echo "hi"; fi'));
    expect(element.querySelector(".hljs-keyword")?.textContent).toBe("if");
    expect(element.querySelectorAll('[class*="hljs-"]').length).toBeGreaterThan(1);
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "sh" });
  });

  it("only re-highlights code blocks whose content or language changed", async () => {
    const { editor, element } = await make({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [{ type: "text", text: "const value = 42;" }],
        },
      ],
    });
    const initialKeywords = [...element.querySelectorAll(".hljs-keyword")];
    expect(initialKeywords.map((node) => node.textContent)).toEqual(["const"]);

    lowlightCalls.length = 0;
    // Editing an unrelated paragraph shifts the code block; its decorations map without lowlight.
    editor.view.dispatch(editor.state.tr.insertText("!", 6));
    expect(lowlightCalls).toEqual([]);
    expect(element.querySelector(".hljs-keyword")?.textContent).toBe("const");

    const codeContentStart = editor.state.doc.child(0).nodeSize + 1;
    editor.view.dispatch(editor.state.tr.insertText(" ", codeContentStart));
    expect(lowlightCalls).toEqual(["ts"]);
    expect(element.querySelectorAll(".hljs-keyword")).toHaveLength(1);

    lowlightCalls.length = 0;
    await chooseLanguage(element, "JavaScript");
    expect(lowlightCalls).toEqual(["js"]);
    expect(element.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(element.querySelectorAll(".hljs-keyword")).toHaveLength(1);
  });

  it("re-highlights a block when its text is replaced with identical text", async () => {
    const { editor, element } = await make(codeDoc("ts", "const value = 42;"));
    expect(element.querySelector(".hljs-keyword")?.textContent).toBe("const");

    lowlightCalls.length = 0;
    const codeBlock = editor.state.doc.firstChild!;
    const from = 1;
    const to = 1 + codeBlock.content.size;
    editor.view.dispatch(
      editor.state.tr.replaceWith(from, to, editor.state.schema.text("const value = 42;")),
    );
    expect(lowlightCalls).toEqual(["ts"]);
    expect(element.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(element.querySelector(".hljs-number")?.textContent).toBe("42");
    expect(element.querySelectorAll(".hljs-keyword")).toHaveLength(1);
  });

  const twoBlocks = {
    type: "doc",
    content: [
      ...codeDoc("ts", "const first = 1;").content,
      { type: "paragraph", content: [{ type: "text", text: "Notes" }] },
      ...codeDoc("js", "const second = 2;").content,
    ],
  };

  it("visits no decoration when typing outside every code block", async () => {
    const { editor } = await make(twoBlocks);
    const inParagraph = editor.state.doc.child(0).nodeSize + 1;
    const find = vi.spyOn(DecorationSet.prototype, "find");
    editor.state.apply(editor.state.tr.insertText("x", inParagraph));
    const visited = find.mock.results.flatMap((result) => result.value as unknown[]);
    find.mockRestore();
    expect(visited).toEqual([]);
  });

  it("drops the colours of a code block that turns into a paragraph", async () => {
    const { editor, element } = await make(twoBlocks);
    const first = editor.state.doc.child(0);
    const paragraph = editor.schema.nodes.paragraph!;
    await act(async () => {
      editor.view.dispatch(editor.state.tr.setBlockType(1, first.nodeSize - 1, paragraph));
    });
    expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(element.querySelector('p [class*="hljs-"]')).toBeNull();
    expect([...element.querySelectorAll(".hljs-number")].map((node) => node.textContent)).toEqual([
      "2",
    ]);
  });

  it("keeps the colours when a block is replaced with the very same content", async () => {
    const { editor, element } = await make(codeDoc("ts", "const a = 1;"));
    const end = editor.state.doc.child(0).nodeSize - 1;
    await act(async () => {
      editor.view.dispatch(editor.state.tr.replace(1, end, editor.state.doc.slice(1, end)));
    });
    expect(element.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(element.querySelector(".hljs-number")?.textContent).toBe("1");
  });

  it("updates the decorations when the language changes", async () => {
    const { editor, element } = await make(codeDoc("bash", "const value = 42;"));
    expect(element.querySelector(".hljs-keyword")).toBeNull();

    await chooseLanguage(element, "TypeScript");
    expect(element.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(element.querySelector(".hljs-number")?.textContent).toBe("42");

    await chooseLanguage(element, "Plain text");
    expect(element.querySelector('[class*="hljs-"]')).toBeNull();
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: null });
  });

  it("uses the same single language catalog for highlighting and the selector", async () => {
    expect(CODE_LANGUAGES).toBe(HIGHLIGHT_LANGUAGES);
    expect(HIGHLIGHT_LANGUAGES).toEqual(CODE_LANGUAGE_CATALOG.map((entry) => entry.id));
    expect(HIGHLIGHT_LANGUAGES).toHaveLength(19);
    expect(HIGHLIGHT_LANGUAGES).toEqual(
      expect.arrayContaining([
        "bash",
        "sh",
        "zsh",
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
  it("indents the current line at the caret and keeps the editor focused", async () => {
    const { editor } = await make(codeDoc("ts", "const a = 1;\nlet b = 2;"));
    editor.view.focus();
    selectCode(editor, 4);
    expect(press(editor, "Tab")).toBe(true);
    expect(editor.state.doc.textContent).toBe("  const a = 1;\nlet b = 2;");
    expect(editor.state.selection.from).toBe(6);
    expect(editor.state.selection.$from.parent.type.name).toBe("codeBlock");
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("indents and outdents every touched line of a multi-line selection", async () => {
    const { editor } = await make(codeDoc("ts", "a\nb"));
    selectCode(editor, 1, 4);
    expect(press(editor, "Tab")).toBe(true);
    expect(editor.state.doc.textContent).toBe("  a\n  b");
    expect(editor.state.selection.$from.parent.type.name).toBe("codeBlock");

    const blockEnd = editor.state.doc.firstChild!.nodeSize - 1;
    selectCode(editor, 1, blockEnd);
    expect(press(editor, "Tab", { shift: true })).toBe(true);
    expect(editor.state.doc.textContent).toBe("a\nb");
  });

  it("outdents at most two leading spaces and lets Shift+Tab leave an unindented line", async () => {
    const { editor } = await make(codeDoc("ts", "    one\nnoindent"));
    selectCode(editor, 3);
    expect(press(editor, "Tab", { shift: true })).toBe(true);
    expect(editor.state.doc.textContent).toBe("  one\nnoindent");

    const secondLine = editor.state.doc.textContent.indexOf("noindent") + 2;
    selectCode(editor, secondLine);
    expect(press(editor, "Tab", { shift: true })).toBe(false);
    expect(editor.state.doc.textContent).toBe("  one\nnoindent");
  });

  it("lets Tab leave the block from the end of its last line", async () => {
    const { editor } = await make(codeDoc("ts", "const a = 1;\nlet b = 2;"));
    const codeEnd = 1 + editor.state.doc.firstChild!.content.size;
    selectCode(editor, codeEnd);
    expect(press(editor, "Tab")).toBe(false);
    expect(editor.state.doc.textContent).toBe("const a = 1;\nlet b = 2;");

    selectCode(editor, codeEnd - 1);
    expect(press(editor, "Tab")).toBe(true);
    expect(editor.state.doc.textContent).toBe("const a = 1;\n  let b = 2;");
  });

  it("indents an empty last line and lets Shift+Tab leave when nothing can be outdented", async () => {
    const { editor } = await make(codeDoc("ts", "if (x) {\n"));
    const codeEnd = () => 1 + editor.state.doc.firstChild!.content.size;
    selectCode(editor, codeEnd());
    expect(press(editor, "Tab")).toBe(true);
    expect(editor.state.doc.textContent).toBe("if (x) {\n  ");

    selectCode(editor, codeEnd());
    expect(press(editor, "Tab", { shift: true })).toBe(true);
    expect(editor.state.doc.textContent).toBe("if (x) {\n");

    selectCode(editor, codeEnd());
    expect(press(editor, "Tab", { shift: true })).toBe(false);
    expect(editor.state.doc.textContent).toBe("if (x) {\n");
  });

  it("keeps a backward selection backward after indent and outdent", async () => {
    const { editor } = await make(codeDoc("ts", "a\nb"));
    const { tr } = editor.state;
    tr.setSelection(TextSelection.create(tr.doc, 4, 1));
    editor.view.dispatch(tr);
    expect(editor.state.selection.anchor).toBeGreaterThan(editor.state.selection.head);

    expect(press(editor, "Tab")).toBe(true);
    expect(editor.state.doc.textContent).toBe("  a\n  b");
    expect(editor.state.selection.anchor).toBeGreaterThan(editor.state.selection.head);

    expect(press(editor, "Tab", { shift: true })).toBe(true);
    expect(editor.state.doc.textContent).toBe("a\nb");
    expect(editor.state.selection.anchor).toBeGreaterThan(editor.state.selection.head);
  });

  it("does not take Tab outside a code block", async () => {
    const { editor } = await make({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
    });
    selectCode(editor, 2);
    expect(press(editor, "Tab")).toBe(false);
    expect(editor.state.doc.textContent).toBe("hello");
  });
});
