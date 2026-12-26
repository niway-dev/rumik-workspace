import { createEditorExtensions, prosemirrorToMarkdown } from "@rumik/markdown";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DescriptionEditorView } from "../description-editor-view";
import { UI_COPY } from "../../../lib/copy/ui-copy";
import { UiCopyProvider, type UiCopy } from "../../../lib/copy/context";
import { DocBlocksView } from "./doc-blocks-view";
import { CODE_LANGUAGES, codeBlockNodeView } from "./editor-code-block";
import { CODE_LANGUAGE_CATALOG } from "./editor-code-highlight";
import { buildCommandItems, filterCommands, runEditorCommand } from "./editor-commands";
import { mockLayout } from "./editor-test-helpers";

beforeAll(mockLayout);
afterEach(() => {
  cleanup();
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

let editorRef: Editor | null = null;
const codeBlockExtensions = createEditorExtensions({ codeBlockView: codeBlockNodeView });

function Harness({ content, editable = true }: { content: object; editable?: boolean }) {
  const editor = useEditor({
    extensions: codeBlockExtensions,
    content,
    editable,
    immediatelyRender: true,
  });
  editorRef = editor;
  return <EditorContent editor={editor} />;
}

async function make(content: object, editable = true) {
  const view = render(<Harness content={content} editable={editable} />);
  await act(async () => {
    await Promise.resolve();
  });
  const editor = editorRef!;
  return { editor, element: view.container, ...view };
}

const triggerIn = (root: ParentNode) =>
  within(root as HTMLElement).getByRole("combobox", { name: /^Code language:/ });
const copyButtonIn = (root: ParentNode) =>
  within(root as HTMLElement).getByRole("button", { name: /Copy code|Copied|Copy failed/ });
const searchInput = () => screen.getByRole("combobox", { name: /Search code language/i });
const optionLabels = () =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
    (option) => option.textContent ?? "",
  );

describe("the code block header", () => {
  it("shows the language by its name and lists the sorted catalog with Plain text last", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("bash"));
    const trigger = triggerIn(element);
    expect(trigger).toHaveTextContent("Bash");
    expect(CODE_LANGUAGES).toHaveLength(19);

    await user.click(trigger);
    await waitFor(() => expect(optionLabels()).toHaveLength(19));
    const sorted = CODE_LANGUAGE_CATALOG.filter((entry) => entry.id !== "plain")
      .map((entry) => entry.label)
      .sort((left, right) => new Intl.Collator("en", { sensitivity: "base" }).compare(left, right));
    expect(optionLabels()).toEqual([...sorted, "Plain text"]);
    expect(optionLabels()).toHaveLength(19);
    expect(optionLabels().slice(0, 3)).toEqual(["Bash", "CSS", "Diff"]);
    expect(optionLabels().at(-1)).toBe("Plain text");
    editor.destroy();
  });

  it("renders the v5 card: header chrome over the editable code", async () => {
    const { editor, element } = await make(codeDoc("bash", "ls -la"));
    const block = element.querySelector<HTMLElement>("[data-code-block]")!;
    expect(block).not.toBeNull();
    const header = block.querySelector<HTMLElement>("[data-code-block-header]")!;
    expect(header).toHaveAttribute("contenteditable", "false");
    expect(header.contains(triggerIn(element))).toBe(true);
    expect(header.contains(copyButtonIn(element))).toBe(true);
    const pre = block.querySelector("pre")!;
    expect(header.compareDocumentPosition(pre) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pre.querySelector("code")?.className).toBe("language-bash");
    expect(pre.querySelector("code")?.textContent).toBe("ls -la");
    editor.destroy();
  });

  it("shows Plain text for a fence with no language, and keeps an unknown language under its own id", async () => {
    const user = userEvent.setup();
    const plain = await make(codeDoc(null));
    expect(triggerIn(plain.element)).toHaveTextContent("Plain text");
    plain.editor.destroy();

    for (const language of ["zig", "ruby"]) {
      const other = await make(codeDoc(language));
      expect(triggerIn(other.element)).toHaveTextContent(language);
      await user.click(triggerIn(other.element));
      await waitFor(() => expect(optionLabels()).toContain(language));
      expect(other.editor.getJSON().content?.[0]?.attrs).toEqual({ language });
      await user.keyboard("{Escape}");
      expect(other.editor.getJSON().content?.[0]?.attrs).toEqual({ language });
      other.editor.destroy();
    }
  });

  it("changes the node's language and nothing else, and plain clears it", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("bash"));
    await user.click(triggerIn(element));
    await user.click(await screen.findByRole("option", { name: "TypeScript" }));
    await waitFor(() => expect(editor.getJSON().content?.[0]).toEqual(codeDoc("ts").content[0]));
    expect(triggerIn(element)).toHaveTextContent("TypeScript");

    await user.click(triggerIn(element));
    await user.click(await screen.findByRole("option", { name: "Plain text" }));
    await waitFor(() => expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: null }));
    expect(triggerIn(element)).toHaveTextContent("Plain text");
    editor.destroy();
  });

  it("keeps the saved Markdown a plain fence, header or not", async () => {
    const { editor } = await make(codeDoc("bash", "ls -la"));
    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: editor.getJSON() });
    expect(markdown).toBe("```bash\nls -la\n```\n");
    editor.destroy();
  });

  it("does not change the language of a read-only editor", async () => {
    const { editor, element } = await make(codeDoc("bash"), false);
    const trigger = triggerIn(element);
    fireEvent.click(trigger);
    expect(screen.queryByRole("option")).toBeNull();
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "bash" });
    editor.destroy();
  });

  it("follows setEditable both ways while mounted", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("bash", "echo hi"), true);
    expect(triggerIn(element)).toBeEnabled();

    await act(async () => {
      editor.setEditable(false);
    });
    await waitFor(() => expect(triggerIn(element)).toBeDisabled());
    await user.click(triggerIn(element));
    expect(screen.queryByRole("option")).toBeNull();

    await act(async () => {
      editor.setEditable(true);
    });
    await waitFor(() => expect(triggerIn(element)).toBeEnabled());
    await user.click(triggerIn(element));
    await user.click(await screen.findByRole("option", { name: "TypeScript" }));
    await waitFor(() => expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "ts" }));
    editor.destroy();
  });

  it("reads the header words live when the language changes while mounted", async () => {
    const user = userEvent.setup();
    const spanish: UiCopy = {
      ...UI_COPY,
      editor: {
        ...UI_COPY.editor,
        codeBlock: {
          ...UI_COPY.editor.codeBlock,
          language: "Lenguaje del código",
          copied: "Copiado",
          copyFailed: "No se pudo copiar",
          copyAria: "Copiar código",
          plain: "Texto plano",
          search: "Buscar un lenguaje",
        },
      },
    };
    const content = codeDoc("bash");
    const view = render(
      <UiCopyProvider copy={UI_COPY} locale="en">
        <Harness content={content} />
      </UiCopyProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const trigger = triggerIn(view.container);
    expect(trigger).toHaveAccessibleName("Code language: Bash");
    expect(copyButtonIn(view.container)).toHaveAccessibleName("Copy code");

    view.rerender(
      <UiCopyProvider copy={spanish} locale="es">
        <Harness content={content} />
      </UiCopyProvider>,
    );
    await waitFor(() =>
      expect(within(view.container).getByRole("button", { name: "Copiar código" })).toBeVisible(),
    );
    const spanishTrigger = within(view.container).getByRole("combobox", {
      name: "Lenguaje del código: Bash",
    });
    await user.click(spanishTrigger);
    await waitFor(() => expect(screen.getByPlaceholderText("Buscar un lenguaje")).toBeTruthy());
    expect(await screen.findByRole("option", { name: "Texto plano" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Plain text" })).toBeNull();
    await user.keyboard("{Escape}");
    editorRef?.destroy();
  });

  it("does nothing when picking the language already stored", async () => {
    for (const stored of [null, "", "plain", "bash"] as const) {
      const user = userEvent.setup();
      const { editor, element } = await make(codeDoc(stored, "echo hi"));
      const steps: unknown[] = [];
      const listener = ({ transaction }: { transaction: { steps: unknown[] } }) => {
        if (transaction.steps.length > 0) steps.push(transaction);
      };
      editor.on("transaction", listener);
      const before = JSON.stringify(editor.getJSON().content?.[0]);
      const option = stored === "bash" ? "Bash" : "Plain text";
      await user.click(triggerIn(element));
      await user.click(await screen.findByRole("option", { name: option }));
      expect(steps, String(stored)).toHaveLength(0);
      expect(JSON.stringify(editor.getJSON().content?.[0])).toBe(before);
      expect(editor.getJSON().content?.[0]?.attrs, String(stored)).toEqual({ language: stored });
      editor.off("transaction", listener);
      editor.destroy();
    }
  });

  it("keeps undo history unchanged when picking the language already set", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("bash", "echo hi"));
    act(() => {
      editor.view.dispatch(
        editor.state.tr.insertText("x", 1 + editor.state.doc.firstChild!.content.size),
      );
    });
    expect(editor.state.doc.textContent).toBe("echo hix");
    await user.click(triggerIn(element));
    await user.click(await screen.findByRole("option", { name: "Bash" }));
    editor.commands.undo();
    expect(editor.state.doc.textContent).toBe("echo hi");
    editor.destroy();
  });

  it("copies the code, shows a check and Copied for two seconds, and announces it", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { editor, element } = await make(codeDoc("bash", "git status"));
    const button = copyButtonIn(element);
    expect(button.textContent).toBe("");
    expect(button.getAttribute("aria-label")).toBe("Copy code");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith("git status");
    expect(button.textContent).toBe("Copied");
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Copied");
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(button.textContent).toBe("");
    expect(button.getAttribute("aria-label")).toBe("Copy code");
    expect(screen.getByRole("status")).toHaveTextContent("");
    editor.destroy();
  });

  it("says so when the clipboard refuses and announces it", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { editor, element } = await make(codeDoc("sh"));
    const button = copyButtonIn(element);
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(button.textContent).toBe("Copy failed"));
    expect(button.getAttribute("aria-label")).toBe("Copy failed");
    expect(screen.getByRole("status")).toHaveTextContent("Copy failed");
    editor.destroy();
  });

  it("keeps the icon copy button visible without hover or focus", async () => {
    const { editor, element } = await make(codeDoc("bash"));
    const button = copyButtonIn(element);
    expect(button).toBeVisible();
    expect(button.style.opacity).not.toBe("0");
    editor.destroy();
  });
});

describe("the code block keyboard and editing behavior", () => {
  it("never edits the document while searching, picks with arrows and Enter, and returns focus to the code", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("bash", "echo hi"));
    editor.commands.setTextSelection(3);
    const before = JSON.stringify(editor.getJSON());
    const selectionBefore = editor.state.selection.from;

    triggerIn(element).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(searchInput()).toHaveFocus());
    await user.keyboard("pyth");
    expect(JSON.stringify(editor.getJSON())).toBe(before);
    expect(editor.state.selection.from).toBe(selectionBefore);
    expect(triggerIn(element)).toHaveTextContent("Bash");

    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "python" }),
    );
    await waitFor(() => expect(editor.view.dom.contains(document.activeElement)).toBe(true));
    expect(editor.state.selection.from).toBe(selectionBefore);

    // Arrow keys move the highlight and Enter picks it.
    const editorB = await make(codeDoc("bash", "echo hi"));
    triggerIn(editorB.element).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(searchInput()).toHaveFocus());
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(editorB.editor.getJSON().content?.[0]?.attrs).toEqual({ language: "css" }),
    );
    editor.destroy();
    editorB.editor.destroy();
  });

  it("closes with Escape without changing the language and returns focus to the code", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("bash", "echo hi"));
    editor.commands.setTextSelection(3);
    await user.click(triggerIn(element));
    await waitFor(() => expect(searchInput()).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: /Search code language/i })).toBeNull(),
    );
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "bash" });
    await waitFor(() => expect(editor.view.dom.contains(document.activeElement)).toBe(true));
    expect(editor.state.selection.from).toBe(3);
    editor.destroy();
  });

  it("returns the caret to the end of this block after a pick when it was in another block", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "intro" }] },
        {
          type: "codeBlock",
          attrs: { language: "bash" },
          content: [{ type: "text", text: "echo hi" }],
        },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [{ type: "text", text: "const a = 1;" }],
        },
      ],
    });
    const firstPos = editor.state.doc.child(0).nodeSize;
    const firstEnd = firstPos + editor.state.doc.nodeAt(firstPos)!.nodeSize - 1;
    const secondPos = firstPos + editor.state.doc.nodeAt(firstPos)!.nodeSize;
    editor.commands.setTextSelection(secondPos + 3);
    const triggers = within(element).getAllByRole("combobox", { name: /^Code language:/ });
    await user.click(triggers[0]!);
    await user.click(await screen.findByRole("option", { name: "TypeScript" }));
    await waitFor(() => expect(editor.getJSON().content?.[1]?.attrs).toEqual({ language: "ts" }));
    await waitFor(() => expect(editor.view.dom.contains(document.activeElement)).toBe(true));
    expect(editor.state.selection.from).toBe(firstEnd);
    expect(editor.state.selection.$from.parent.type.name).toBe("codeBlock");
    expect(editor.state.selection.$from.parentOffset).toBe(7);
    editor.destroy();
  });

  it("returns the caret to the end of this block after Escape when it was in another block", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "intro" }] },
        {
          type: "codeBlock",
          attrs: { language: "bash" },
          content: [{ type: "text", text: "echo hi" }],
        },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [{ type: "text", text: "const a = 1;" }],
        },
      ],
    });
    const firstPos = editor.state.doc.child(0).nodeSize;
    const firstEnd = firstPos + editor.state.doc.nodeAt(firstPos)!.nodeSize - 1;
    const secondPos = firstPos + editor.state.doc.nodeAt(firstPos)!.nodeSize;
    editor.commands.setTextSelection(secondPos + 3);
    const triggers = within(element).getAllByRole("combobox", { name: /^Code language:/ });
    await user.click(triggers[0]!);
    await waitFor(() => expect(searchInput()).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: /Search code language/i })).toBeNull(),
    );
    await waitFor(() => expect(editor.view.dom.contains(document.activeElement)).toBe(true));
    expect(editor.state.selection.from).toBe(firstEnd);
    expect(editor.state.selection.$from.parentOffset).toBe(7);
    editor.destroy();
  });

  it("lets Tab leave the search without touching the document", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("bash", "echo hi"));
    const before = JSON.stringify(editor.getJSON());
    await user.click(triggerIn(element));
    await waitFor(() => expect(searchInput()).toHaveFocus());
    await user.keyboard("{Tab}");
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: /Search code language/i })).toBeNull(),
    );
    expect(JSON.stringify(editor.getJSON())).toBe(before);
    editor.destroy();
  });

  it("treats a language change as one undo step", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("ts", "const a = 1;"));
    act(() => {
      editor.view.dispatch(
        editor.state.tr.insertText("x", 1 + editor.state.doc.firstChild!.content.size),
      );
    });
    expect(editor.state.doc.textContent).toBe("const a = 1;x");

    await user.click(triggerIn(element));
    await user.click(await screen.findByRole("option", { name: "JavaScript" }));
    await waitFor(() => expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "js" }));

    editor.commands.undo();
    expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "ts" });
    expect(editor.state.doc.textContent).toBe("const a = 1;x");
    editor.commands.undo();
    expect(editor.state.doc.textContent).toBe("const a = 1;");
    editor.destroy();
  });

  it("keeps the code DOM and the local caret when the language changes", async () => {
    const user = userEvent.setup();
    const { editor, element } = await make(codeDoc("bash", "echo hi"));
    editor.commands.setTextSelection(4);
    const content = element.querySelector("pre code > div");
    expect(content).not.toBeNull();

    await user.click(triggerIn(element));
    await user.click(await screen.findByRole("option", { name: "TypeScript" }));
    await waitFor(() => expect(editor.getJSON().content?.[0]?.attrs).toEqual({ language: "ts" }));
    expect(element.querySelector("pre code > div")).toBe(content);
    expect(editor.state.selection.from).toBe(4);
    expect(editor.state.selection.$from.parent.type.name).toBe("codeBlock");
    editor.destroy();
  });

  it("leaves no mounted popup, React node view or timer behind on destroy", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { editor, element } = await make(codeDoc("bash", "echo hi"));
    fireEvent.click(triggerIn(element));
    expect(document.querySelector('[data-slot="combobox-content"]')).not.toBeNull();
    const button = copyButtonIn(element);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button.textContent).toBe("Copied");

    editor.destroy();
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.querySelector('[data-slot="combobox-content"]')).toBeNull();
    expect(element.querySelector("[data-code-block]")).toBeNull();
    expect(element.querySelector("[data-node-view-wrapper]")).toBeNull();
    // The pending "Copied" timeout was cleared and the clipboard callback cannot touch a dead view.
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
  });
});

describe("the read-only code block", () => {
  const block = (language: string | null, text: string) => ({
    type: "codeBlock",
    attrs: { language },
    content: [{ type: "text", text }],
  });

  it("draws the same header with the name and copy only, and highlights through lowlight", async () => {
    const blocks = [block("ts", "const value = 42;"), block(null, "plain text")];
    const { container } = render(<DocBlocksView blocks={blocks as never} />);
    const cards = [...container.querySelectorAll<HTMLElement>("[data-code-block]")];
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card.className).toContain("rumik-md-code");
      expect(card.querySelector("[data-code-block-header]")).not.toBeNull();
      expect(within(card).queryByRole("combobox")).toBeNull();
      expect(within(card).getByRole("button", { name: "Copy code" })).toBeVisible();
    }
    expect(within(cards[0]!).getByText("TypeScript")).toBeInTheDocument();
    expect(within(cards[1]!).getByText("Plain text")).toBeInTheDocument();
    expect(cards[0]!.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(cards[0]!.querySelector(".hljs-number")?.textContent).toBe("42");
    expect(cards[1]!.querySelector('[class*="hljs-"]')).toBeNull();

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    fireEvent.click(within(cards[1]!).getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("plain text"));
  });
});

describe("the Terminal command", () => {
  it("is found by terminal, bash and shell, and inserts a bash code block", async () => {
    const { editor, element } = await make({ type: "doc", content: [{ type: "paragraph" }] });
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
    await waitFor(() => expect(element.querySelector("[data-code-block]")).not.toBeNull());
    editor.destroy();
  });
});

describe("the code block picker in the description editor", () => {
  it("opens without saving on blur, and its keys and typing never reach ProseMirror", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => ({ status: "saved" as const, rev: 8 }));
    render(
      <DescriptionEditorView
        presentation="page"
        heading={null}
        ariaLabel="Doc body"
        body={{ rev: 7, content: codeDoc("bash", "echo hi") }}
        onSave={onSave}
        onReload={async () => undefined}
        onNotify={() => {}}
      />,
    );
    const root = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "true"));
    const trigger = await screen.findByRole("combobox", { name: /^Code language:/ });

    await user.click(trigger);
    await waitFor(() => expect(searchInput()).toHaveFocus());
    expect(onSave).not.toHaveBeenCalled();

    await user.keyboard("pyth");
    const codeText = () => root.querySelector("pre code")?.textContent;
    expect(codeText()).toBe("echo hi");
    expect(onSave).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(root));
    expect(codeText()).toBe("echo hi");
    expect(onSave).not.toHaveBeenCalled();

    // Changing the language keeps focus in the code and saves nothing yet; leaving the field saves.
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Shell" }));
    await waitFor(() => expect(trigger).toHaveTextContent("Shell"));
    await waitFor(() => expect(document.activeElement).toBe(root));
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => root.blur());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it("enables the code block selector when the body arrives late", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => ({ status: "saved" as const, rev: 8 }));
    const common = {
      presentation: "page" as const,
      heading: null,
      ariaLabel: "Doc body",
      onSave,
      onReload: async () => undefined,
      onNotify: () => {},
    };
    const view = render(<DescriptionEditorView {...common} body={undefined} />);
    const root = await screen.findByRole("textbox", { name: "Doc body" });
    expect(root).toHaveAttribute("contenteditable", "false");

    view.rerender(
      <DescriptionEditorView {...common} body={{ rev: 7, content: codeDoc("bash", "echo hi") }} />,
    );
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "true"));
    const trigger = await screen.findByRole("combobox", { name: /^Code language:/ });
    await waitFor(() => expect(trigger).toBeEnabled());
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "TypeScript" }));
    await waitFor(() => expect(root.querySelector("pre code")?.className).toContain("language-ts"));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("saves nothing on blur when Plain text is picked for an empty stored language", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => ({ status: "saved" as const, rev: 8 }));
    render(
      <DescriptionEditorView
        presentation="page"
        heading={null}
        ariaLabel="Doc body"
        body={{ rev: 7, content: codeDoc("", "echo hi") }}
        onSave={onSave}
        onReload={async () => undefined}
        onNotify={() => {}}
      />,
    );
    const root = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "true"));
    const trigger = await screen.findByRole("combobox", { name: /^Code language:/ });
    expect(trigger).toHaveTextContent("Plain text");
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Plain text" }));
    await waitFor(() => expect(document.activeElement).toBe(root));
    await act(async () => root.blur());
    await act(async () => {
      await Promise.resolve();
    });
    expect(onSave).not.toHaveBeenCalled();
  });
});
