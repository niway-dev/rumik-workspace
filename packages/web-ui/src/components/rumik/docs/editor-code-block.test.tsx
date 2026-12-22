import { editorExtensions, prosemirrorToMarkdown } from "@rumik/markdown";
import { act, fireEvent } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CODE_LANGUAGES, CodeBlockSnippet } from "./editor-code-block";
import { buildCommandItems, filterCommands, runEditorCommand } from "./editor-commands";
import { mockLayout } from "./editor-test-helpers";

beforeAll(mockLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const codeDoc = (language: string | null, code = "bun run verify") => ({
  type: "doc",
  content: [
    {
      type: "codeBlock",
      attrs: { language },
      content: [{ type: "text", text: code }],
    },
  ],
});

function make(content: object, editable = true) {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    editable,
    extensions: [...editorExtensions, CodeBlockSnippet],
    content,
  });
  return { editor, element };
}

const select = (root: ParentNode) =>
  root.querySelector<HTMLSelectElement>('select[aria-label="Code language"]')!;
const copyButton = (root: ParentNode) =>
  root.querySelector<HTMLButtonElement>("button[aria-label]")!;

describe("the code block header", () => {
  it("lists the expanded language catalog with bash and sh first", () => {
    const { editor, element } = make(codeDoc("bash"));
    const options = [...select(element).options].map((option) => option.value);
    expect(options).toEqual([...CODE_LANGUAGES]);
    expect(options).toHaveLength(19);
    expect(options.slice(0, 3)).toEqual(["bash", "sh", "zsh"]);
    expect(options).toEqual(
      expect.arrayContaining([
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
    expect(select(element).value).toBe("bash");
    expect(element.querySelector("code")?.className).toBe("language-bash");
    editor.destroy();
  });

  it("renders the v5 card: a header chrome bar over the editable code", () => {
    const { editor, element } = make(codeDoc("bash", "ls -la"));
    const block = element.querySelector<HTMLElement>("[data-code-block]")!;
    expect(block).not.toBeNull();
    const header = block.querySelector<HTMLElement>(":scope > div")!;
    expect(header.contentEditable).toBe("false");
    expect(header.contains(select(element))).toBe(true);
    expect(header.contains(copyButton(element))).toBe(true);
    const pre = block.querySelector("pre")!;
    expect(header.compareDocumentPosition(pre) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pre.querySelector("code")).not.toBeNull();
    editor.destroy();
  });

  it("shows plain for a fence with no language, and keeps an unknown language selectable", () => {
    const plain = make(codeDoc(null));
    expect(select(plain.element).value).toBe("plain");
    plain.editor.destroy();

    for (const language of ["zig", "ruby"]) {
      const other = make(codeDoc(language));
      expect(select(other.element).value).toBe(language);
      expect([...select(other.element).options].map((option) => option.value)).toContain(language);
      // Opening it rewrote nothing.
      expect(other.editor.getJSON().content?.[0]?.attrs).toEqual({ language });
      other.editor.destroy();
    }
  });

  it("changes the node's language and nothing else, and plain clears it", () => {
    const { editor, element } = make(codeDoc("bash"));
    fireEvent.change(select(element), { target: { value: "ts" } });
    expect(editor.getJSON().content?.[0]).toEqual(codeDoc("ts").content[0]);
    expect(select(element).value).toBe("ts");
    fireEvent.change(select(element), { target: { value: "plain" } });
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: null });
    editor.destroy();
  });

  it("keeps the saved Markdown a plain fence, header or not", () => {
    const { editor } = make(codeDoc("bash", "ls -la"));
    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: editor.getJSON() });
    expect(markdown).toBe("```bash\nls -la\n```\n");
    editor.destroy();
  });

  it("does not change the language of a read-only editor", () => {
    const { editor, element } = make(codeDoc("bash"), false);
    expect(select(element).disabled).toBe(true);
    fireEvent.change(select(element), { target: { value: "sql" } });
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "bash" });
    editor.destroy();
  });

  it("copies the code, says Copied for a moment, and then goes back", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { editor, element } = make(codeDoc("bash", "git status"));
    const button = copyButton(element);
    expect(button).toHaveProperty("textContent", "Copy");
    expect(button.getAttribute("aria-label")).toBe("Copy code");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith("git status");
    expect(button.textContent).toBe("Copied");
    expect(button.getAttribute("aria-label")).toBe("Copied");
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(button.textContent).toBe("Copy");
    expect(button.getAttribute("aria-label")).toBe("Copy code");
    editor.destroy();
  });

  it("says so when the clipboard refuses", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { editor, element } = make(codeDoc("sh"));
    await act(async () => {
      fireEvent.click(copyButton(element));
    });
    expect(copyButton(element).textContent).toBe("Copy failed");
    editor.destroy();
  });

  it("reveals Copy on hover and focus only", () => {
    const { editor, element } = make(codeDoc("bash"));
    const button = copyButton(element);
    const block = element.querySelector<HTMLElement>("[data-code-block]")!;
    expect(button.style.opacity).toBe("0");
    fireEvent.mouseEnter(block);
    expect(button.style.opacity).toBe("1");
    fireEvent.mouseLeave(block);
    expect(button.style.opacity).toBe("0");
    fireEvent.focusIn(button);
    expect(button.style.opacity).toBe("1");
    editor.destroy();
  });
});

describe("the Terminal command", () => {
  it("is found by terminal, bash and shell, and inserts a bash code block", () => {
    const { editor } = make({ type: "doc", content: [{ type: "paragraph" }] });
    editor.commands.insertContent("/term");
    const items = buildCommandItems(editor);
    for (const query of ["terminal", "bash", "shell"]) {
      expect(filterCommands(items, query)[0]?.id).toBe("terminal");
    }
    const to = editor.state.selection.from;
    expect(runEditorCommand(editor, "terminal", { from: to - 5, to })).toBe(true);
    expect(editor.getJSON().content?.[0]).toEqual({
      type: "codeBlock",
      attrs: { language: "bash" },
    });
    editor.destroy();
  });
});
