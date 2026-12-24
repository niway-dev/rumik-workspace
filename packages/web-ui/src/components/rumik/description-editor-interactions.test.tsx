import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorPort,
  type DescriptionEditorMenus,
  type DescriptionEditorViewProps,
} from "./description-editor-view";
import { defaultTriggers } from "./docs/editor-triggers";
import { defineSuggestionProvider } from "./docs/editor-suggestions";
import type { DocOutlineEntry } from "./docs/doc-outline";

/** Lets a save started by the last event run its course (a microtask and a timer tick). */
const settled = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeAll(() => {
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

afterEach(() => vi.restoreAllMocks());

const text = (value: string) => ({ type: "text", text: value });
const paragraph = (value?: string) =>
  value === undefined ? { type: "paragraph" } : { type: "paragraph", content: [text(value)] };
const body = (...content: unknown[]) => ({ type: "doc", content });
const EMPTY = { rev: 1, content: body(paragraph()) };

type Saved = { content: { content?: Array<{ type: string; attrs?: { level?: number } }> } };

function setup(props: Partial<DescriptionEditorViewProps> = {}) {
  const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({
    status: "saved",
    rev: 9,
  }));
  const onNotify = vi.fn<DescriptionEditorViewProps["onNotify"]>();
  const onOutlineChange = vi.fn<(outline: DocOutlineEntry[]) => void>();
  const props_: DescriptionEditorViewProps = {
    presentation: "page",
    heading: null,
    ariaLabel: "Doc body",
    body: EMPTY,
    onSave,
    onReload: async () => undefined,
    onNotify,
    onOutlineChange,
    ...props,
  };
  const view = render(<DescriptionEditorView {...props_} />);
  const user = userEvent.setup();
  return {
    ...view,
    onSave,
    onNotify,
    onOutlineChange,
    user,
    rerender: (next: Partial<DescriptionEditorViewProps>) =>
      view.rerender(<DescriptionEditorView {...props_} {...next} />),
  };
}

async function editor(name = "Doc body") {
  const node = await screen.findByRole("textbox", { name });
  await waitFor(() => expect(node).toHaveAttribute("contenteditable", "true"));
  return node;
}

async function readerEditor(name = "Doc body") {
  const node = await screen.findByRole("textbox", { name });
  await waitFor(() => expect(node).toHaveAttribute("contenteditable", "false"));
  return node;
}

const savedBlocks = (onSave: { mock: { calls: unknown[][] } }): string[] => {
  const saved = onSave.mock.calls.at(-1)?.[0] as Saved | undefined;
  return (saved?.content.content ?? []).map((node) => node.type);
};

type User = ReturnType<typeof userEvent.setup>;

/** The `/` command: type it, choose Paste as Markdown, and wait for the paste target to take focus. */
async function openPasteTarget(user: User, query = "paste") {
  await user.keyboard(`/${query}`);
  await screen.findByRole("option", { name: /Paste as Markdown/ });
  await user.keyboard("{Enter}");
  const target = await screen.findByRole("textbox", { name: "Markdown to paste" });
  await waitFor(() => expect(target).toHaveFocus());
  return target;
}

/** Choose Paste as Markdown from `/`, then paste into its target the way the browser does. */
async function pasteAsMarkdown(user: User, markdown: string) {
  await openPasteTarget(user);
  await user.paste(markdown);
}

describe("the empty-page hint", () => {
  it("shows on an empty editable page, ties to the editor and stays out of the document", async () => {
    setup();
    const root = await editor();
    const hint = await screen.findByTestId("empty-page-hint");
    expect(hint).toHaveTextContent(/^Type \/ for commands$/);
    // The text keeps the column's left edge, so the hint takes no gutter offset.
    expect(hint.style.left).toBe("");
    expect(root).toHaveAttribute("aria-describedby", hint.id);
    expect(root.contains(hint)).toBe(false);
    expect(root.textContent).toBe("");
  });

  it("goes with the first character and is not saved", async () => {
    const { user, onSave } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("Hi");
    await waitFor(() => expect(screen.queryByTestId("empty-page-hint")).toBeNull());
    expect(root).not.toHaveAttribute("aria-describedby");
    await user.keyboard("{Backspace}{Backspace}");
    await screen.findByTestId("empty-page-hint");
    // Back to what was loaded: nothing to save, and the hint never reached the body.
    root.blur();
    await settled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("is absent on a page that has content, a reader's page and the issue field", async () => {
    const filled = setup({ body: { rev: 1, content: body(paragraph("Intro")) } });
    await editor();
    expect(screen.queryByTestId("empty-page-hint")).toBeNull();
    filled.unmount();

    const reader = setup({ readOnly: true });
    await readerEditor();
    expect(screen.queryByTestId("empty-page-hint")).toBeNull();
    reader.unmount();

    setup({ presentation: "field", heading: "Description", ariaLabel: "Description" });
    await editor("Description");
    expect(screen.queryByTestId("empty-page-hint")).toBeNull();
  });

  it("hides when the page turns read-only and returns when it is editable again", async () => {
    const page = setup();
    await editor();
    await screen.findByTestId("empty-page-hint");
    page.rerender({ readOnly: true });
    await waitFor(() => expect(screen.queryByTestId("empty-page-hint")).toBeNull());
    page.rerender({ readOnly: false });
    await screen.findByTestId("empty-page-hint");
  });
});

describe("the / menu on the Docs page", () => {
  it("opens at the start of a block, filters, and commits with the keyboard in one undo step", async () => {
    const { user, onSave } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("/head");
    const list = await screen.findByRole("listbox", { name: "Commands" });
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining("Heading 1")]),
    );
    expect(options.every((option) => /Heading/.test(option.textContent ?? ""))).toBe(true);
    expect(root).toHaveAttribute("aria-haspopup", "listbox");
    expect(list).toBeInTheDocument();

    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.queryByRole("listbox")).toBeNull();
    // The second row is Heading 2; the typed `/head` is gone and the caret stays in the heading.
    expect(root.querySelector("h2")).not.toBeNull();
    expect(root.textContent).toBe("");
    await user.keyboard("Plan");
    expect(root.querySelector("h2")).toHaveTextContent("Plan");

    root.blur();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(savedBlocks(onSave)[0]).toBe("heading");
  });

  it("commits with the pointer without moving the caret or losing focus", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("/quote");
    await user.click(await screen.findByRole("option", { name: /Quote/ }));
    await waitFor(() => expect(root.querySelector("blockquote")).not.toBeNull());
    expect(document.activeElement).toBe(root);
  });

  it("Escape closes the menu, keeps the text and leaves the field only on the next Escape", async () => {
    const { user, onSave } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("/head");
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(root.textContent).toBe("/head");
    expect(document.activeElement).toBe(root);
    // The typed text is still a document change, so the next Escape saves it as the field is left.
    await user.keyboard("{Escape}");
    expect(document.activeElement).not.toBe(root);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it("shows a message and keeps Enter as a line break when nothing matches", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("/zzzz");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/no results/i));
    await user.keyboard("{Enter}");
    expect(root.querySelectorAll("p").length).toBe(2);
  });

  it("does not open for a slash that is not at the start of a block", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("a/b and https://x.dev/path");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(root.textContent).toBe("a/b and https://x.dev/path");
  });

  it("closes when the page turns read-only, and a reader never gets a menu", async () => {
    const page = setup();
    const root = await editor();
    await page.user.click(root);
    await page.user.keyboard("/head");
    await screen.findByRole("listbox");
    page.rerender({ readOnly: true });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(root).toHaveAttribute("contenteditable", "false");
    await page.user.click(root);
    await page.user.keyboard("/");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes when the body is reloaded under it", async () => {
    let calls = 0;
    const onReload = vi.fn(async () => ({ rev: 5, content: body(paragraph("Fresh")) }));
    const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => {
      calls += 1;
      return { status: "conflict" };
    });
    const { user } = setup({ onReload, onSave });
    const root = await editor();
    await user.click(root);
    await user.keyboard("x");
    root.blur();
    await user.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() => expect(root.textContent).toBe("Fresh"));
    expect(calls).toBe(1);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("Markdown typing on the Docs page", () => {
  it("turns typed Markdown into blocks and sends the new headings to the outline", async () => {
    const { user, onOutlineChange } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("## Release plan{Enter}Body{Enter}- one{Enter}two");
    expect(root.querySelector("h2")).toHaveTextContent("Release plan");
    expect(root.querySelectorAll("ul li").length).toBe(2);
    await waitFor(() =>
      expect(onOutlineChange).toHaveBeenLastCalledWith([
        expect.objectContaining({ text: "Release plan", level: 2 }),
      ]),
    );
  });

  it("leaves the issue field's typing exactly as before: no menu, `/` stays text", async () => {
    const { user } = setup({
      presentation: "field",
      heading: "Description",
      ariaLabel: "Description",
    });
    const root = await editor("Description");
    await user.click(root);
    await user.keyboard("/head");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(root.textContent).toBe("/head");
    expect(root).not.toHaveAttribute("aria-haspopup");
    // Escape still leaves the field, as the issue peek relies on.
    await user.keyboard("{Escape}");
    expect(document.activeElement).not.toBe(root);
  });
});

describe("Paste as Markdown on the Docs page", () => {
  const markdown = "# Plan\n\nSome **bold** text.\n\n- one\n- two\n";

  it("offers Paste as Markdown in the `/` menu, found by paste, markdown or clipboard", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("/");
    await screen.findByRole("option", { name: /Paste as Markdown/ });
    await user.keyboard("{Backspace}/clip");
    expect(await screen.findAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}md");
    await screen.findByRole("option", { name: /Paste as Markdown/ });
    await user.keyboard("{Backspace}{Backspace}head");
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: /Paste as Markdown/ })).toBeNull(),
    );
  });

  it("opens an accessible paste target, with the typed `/query` removed and no hint left", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    const target = await openPasteTarget(user);
    expect(root.textContent).toBe("");
    expect(screen.getByRole("group", { name: "Paste as Markdown" })).toBeInTheDocument();
    expect(target).toHaveAccessibleDescription(/press (Ctrl\+V|⌘V) here\. Esc cancels/i);
    // Typing into it does not write anywhere.
    await user.keyboard("abc");
    expect(target).toHaveValue("");
    expect(root.textContent).toBe("");
  });

  it("inserts blocks in one undo step and tells the outline", async () => {
    const { user, onOutlineChange, onSave } = setup();
    const root = await editor();
    await user.click(root);
    await pasteAsMarkdown(user, markdown);
    await waitFor(() => expect(root.querySelector("h1")).toHaveTextContent("Plan"));
    expect(root.querySelector("strong")).toHaveTextContent("bold");
    expect(root.querySelectorAll("ul li").length).toBe(2);
    expect(screen.queryByTestId("empty-page-hint")).toBeNull();
    // The target is gone and the caret is back in the page.
    expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull();
    await waitFor(() => expect(root).toHaveFocus());
    await waitFor(() =>
      expect(onOutlineChange).toHaveBeenLastCalledWith([
        expect.objectContaining({ text: "Plan", level: 1 }),
      ]),
    );

    root.blur();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(savedBlocks(onSave)).toEqual(expect.arrayContaining(["heading", "bulletList"]));
  });

  it("undoes a Markdown paste", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await pasteAsMarkdown(user, markdown);
    await waitFor(() => expect(root.querySelector("h1")).not.toBeNull());
    await waitFor(() => expect(root).toHaveFocus());
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(root.querySelector("h1")).toBeNull());
    expect(root.querySelector("ul")).toBeNull();
    expect(root.textContent).toBe("");
  });

  it("leaves Ctrl+Shift+V and an ordinary paste to the browser: the text is not parsed", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("{Control>}{Shift>}v{/Shift}{/Control}");
    await user.paste("# Not a heading");
    await waitFor(() => expect(root.textContent).toContain("# Not a heading"));
    expect(root.querySelector("h1")).toBeNull();
    expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull();
    await user.paste("\n# Plain too");
    await waitFor(() => expect(root.textContent).toContain("# Plain too"));
    expect(root.querySelector("h1")).toBeNull();
  });

  it("cancels with Escape: the page keeps what it had and takes the caret back", async () => {
    const { user } = setup({ body: { rev: 1, content: body(paragraph("Keep me")) } });
    const root = await editor();
    await user.click(root);
    await openPasteTarget(user);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull(),
    );
    await waitFor(() => expect(root).toHaveFocus());
    expect(root.textContent).toBe("Keep me");
    // Nothing is waiting: a later paste is an ordinary one.
    await user.paste("# Later");
    await waitFor(() => expect(root.textContent).toContain("# Later"));
    expect(root.querySelector("h1")).toBeNull();
  });

  it("cancels with the Cancel button", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await openPasteTarget(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull();
    await waitFor(() => expect(root).toHaveFocus());
  });

  it("cancels when the document changes under it, and a late paste does nothing", async () => {
    const onCollabPort = vi.fn();
    const { user } = setup({ onCollabPort });
    const root = await editor();
    await waitFor(() => expect(onCollabPort).toHaveBeenCalledTimes(1));
    const port = onCollabPort.mock.calls[0]?.[0] as DescriptionEditorPort;
    await user.click(root);
    await openPasteTarget(user);
    // Another member's step lands while the target is open.
    act(() => port.dispatch(port.getState().tr.insertText("remote", 1)));
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull(),
    );
    expect(root.textContent).toBe("remote");
    expect(root.querySelector("h1")).toBeNull();
  });

  it("cancels when the caret goes back to the page", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await openPasteTarget(user);
    await user.click(root);
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull(),
    );
  });

  it("cancels when the page turns read-only", async () => {
    const { user, rerender } = setup();
    const root = await editor();
    await user.click(root);
    await openPasteTarget(user);
    rerender({ readOnly: true });
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull(),
    );
    expect(root.textContent).toBe("");
  });

  it("stays open and says so when the clipboard has no text", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    const target = await openPasteTarget(user);
    fireEvent.paste(target, { clipboardData: { getData: () => "" } });
    expect(await screen.findByRole("status")).toHaveTextContent(/no text to paste/);
    await user.paste("# Now");
    await waitFor(() => expect(root.querySelector("h1")).toHaveTextContent("Now"));
  });

  it("changes nothing on unsupported Markdown and offers the text as it is", async () => {
    const { user, onSave } = setup({ body: { rev: 1, content: body(paragraph("Keep me")) } });
    const root = await editor();
    await user.click(root);
    await pasteAsMarkdown(user, "# Title\n\n<div>raw html</div>\n");
    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent(/Nothing was pasted/);
    expect(root.textContent).toBe("Keep me");
    expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull();
    root.blur();
    await settled();
    expect(onSave).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Paste as text" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(root.textContent).toContain("# Title");
    expect(root.textContent).toContain("<div>raw html</div>");
    expect(root.querySelector("h1")).toBeNull();
  });

  it("can drop the offer without pasting", async () => {
    const { user } = setup({ body: { rev: 1, content: body(paragraph("Keep me")) } });
    const root = await editor();
    await user.click(root);
    await pasteAsMarkdown(user, "<div>raw</div>");
    await user.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(root.textContent).toBe("Keep me");
  });

  it("never applies pasted front matter, and says so", async () => {
    const { user, onNotify } = setup();
    const root = await editor();
    await user.click(root);
    await pasteAsMarkdown(user, "---\ntitle: Hijack\ntags: [a]\n---\n\n# Body\n");
    await waitFor(() => expect(root.querySelector("h1")).toHaveTextContent("Body"));
    expect(root.textContent).not.toContain("Hijack");
    expect(onNotify).toHaveBeenCalledWith(
      expect.stringMatching(/front matter was not applied/),
      "info",
    );
  });

  it("refuses Markdown over 512 KiB before parsing it", async () => {
    const { user, onNotify } = setup();
    const root = await editor();
    await user.click(root);
    await pasteAsMarkdown(user, "a".repeat(512 * 1024 + 1));
    await waitFor(() =>
      expect(onNotify).toHaveBeenCalledWith(expect.stringMatching(/too large/), "error"),
    );
    expect(root.textContent).toBe("");
    expect(screen.queryByRole("group", { name: "Paste as Markdown" })).toBeNull();
  });

  it("is not offered to a reader, and the issue field has no `/` menu at all", async () => {
    const reader = setup({ readOnly: true });
    const readRoot = await readerEditor();
    await reader.user.click(readRoot);
    await reader.user.keyboard("/paste");
    expect(screen.queryByRole("option", { name: /Paste as Markdown/ })).toBeNull();
    expect(readRoot.textContent).toBe("");
    reader.unmount();

    const field = setup({
      presentation: "field",
      heading: "Description",
      ariaLabel: "Description",
    });
    const root = await editor("Description");
    await field.user.click(root);
    await field.user.keyboard("{Control>}{Shift>}v{/Shift}{/Control}");
    await field.user.paste("# Plain");
    await waitFor(() => expect(root.textContent).toContain("# Plain"));
    expect(root.querySelector("h1")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await field.user.keyboard("/paste");
    expect(screen.queryByRole("option", { name: /Paste as Markdown/ })).toBeNull();
  });
});

describe("the hook for documents, tags and people", () => {
  it("serves an extra trigger through a host provider, with no link module involved", async () => {
    const onSelect = vi.fn();
    const mention = defineSuggestionProvider<{ id: string; title: string }>({
      triggers: ["mention"],
      label: "Documents",
      getItems: (query) =>
        [{ id: "DOC-1", title: "Runbook" }].filter((doc) =>
          doc.title.toLowerCase().includes(query.toLowerCase()),
        ),
      toOption: (doc) => ({ id: doc.id, label: doc.title }),
      onSelect: (doc, { editor, range }) => {
        onSelect(doc.id);
        editor.chain().focus().insertContentAt(range, `[[${doc.id}]]`).run();
      },
    });
    const menus: DescriptionEditorMenus = {
      triggers: defaultTriggers().filter((trigger) => trigger.id === "mention"),
      providers: [mention],
    };
    const { user } = setup({ editorMenus: menus });
    const root = await editor();
    await user.click(root);
    await user.keyboard("see @run");
    await screen.findByRole("listbox", { name: "Documents" });
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("DOC-1");
    expect(root.textContent).toBe("see [[DOC-1]]");
  });

  it("opens no `@` menu until a host asks for one, and `/` offers no entry that would do nothing", async () => {
    const { user } = setup();
    const root = await editor();
    await user.click(root);
    await user.keyboard("@ana");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.keyboard("{Control>}a{/Control}{Backspace}/");
    await screen.findByRole("listbox", { name: "Commands" });
    const names = screen.getAllByRole("option").map((option) => option.textContent ?? "");
    for (const hidden of ["Link to document", "New document", "Mention person", "Tag"]) {
      expect(names.some((name) => name.startsWith(hidden))).toBe(false);
    }
  });
});
