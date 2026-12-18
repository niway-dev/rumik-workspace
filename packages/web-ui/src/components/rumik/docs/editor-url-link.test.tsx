import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runEditorCommand } from "./editor-commands";
import {
  applyUrlLink,
  openUrlLinkSession,
  openUrlLinkSessionForSelection,
  parseExternalUrl,
} from "./editor-url-link";
import {
  createEditor,
  mockLayout,
  normalized,
  paragraph,
  text,
  typeText,
} from "./editor-test-helpers";
import { useEditorUrlLink } from "./use-editor-url-link";

beforeAll(mockLayout);
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** An empty paragraph with `/link` typed into it, and the range the menu would replace. */
function withTrigger(before = "") {
  const editor = createEditor();
  if (before) typeText(editor, before);
  const from = editor.state.selection.from;
  typeText(editor, "/link");
  return { editor, range: { from, to: editor.state.selection.from } };
}

const inline = (editor: ReturnType<typeof createEditor>) =>
  (editor.getJSON().content?.[0]?.content ?? []) as {
    type: string;
    text?: string;
    marks?: { type: string; attrs?: { href?: string } }[];
  }[];

describe("parseExternalUrl", () => {
  it.each([
    ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
    ["  http://example.com  ", "http://example.com"],
    ["HTTPS://Example.com/Path", "https://Example.com/Path"],
    ["example.com", "https://example.com"],
    ["www.example.com/docs", "https://www.example.com/docs"],
    ["localhost:3000/app", "https://localhost:3000/app"],
    ["example.com:8080", "https://example.com:8080"],
    ["mailto:me@example.com", "mailto:me@example.com"],
    ["me@example.com", "mailto:me@example.com"],
    ["https://example.com/a_(b)", "https://example.com/a_(b)"],
  ])("accepts %j", (input, href) => {
    expect(parseExternalUrl(input)).toEqual({ ok: true, href });
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["javascript:alert(1)", "unsupported"],
    ["JaVaScRiPt:alert(1)", "unsupported"],
    ["data:text/html,<b>x</b>", "unsupported"],
    ["vbscript:x", "unsupported"],
    ["file:///etc/passwd", "unsupported"],
    ["ftp://example.com", "unsupported"],
    ["tel:+123", "unsupported"],
    ["java\nscript:alert(1)", "invalid"],
    ["java\tscript:alert(1)", "invalid"],
    ["\u0000javascript:alert(1)", "invalid"],
    ["//example.com", "invalid"],
    ["/relative/path", "invalid"],
    ["#anchor", "invalid"],
    ["just words", "invalid"],
    ["nodots", "invalid"],
    ["https://", "invalid"],
    ["https://exa mple.com", "invalid"],
    ["https://example.com/<x>", "invalid"],
    ['https://example.com/"x', "invalid"],
    ["mailto:", "invalid"],
    ["mailto:nobody", "invalid"],
    ["https://user:pass@example.com", "credentials"],
    ["https://user@example.com", "credentials"],
    // The reserved mention host: a typed address must never forge a member mention.
    ["https://mention.rumik.invalid/v1/member/m_1", "unsupported"],
    ["mention.rumik.invalid/v1/member/m_1", "unsupported"],
    [`https://example.com/${"a".repeat(2100)}`, "invalid"],
  ])("refuses %j", (input, issue) => {
    expect(parseExternalUrl(input)).toEqual({ ok: false, issue });
  });
});

describe("applyUrlLink", () => {
  it("replaces the trigger with linked text and leaves the caret after it, unlinked", () => {
    const { editor, range } = withTrigger("See ");
    const session = openUrlLinkSession(editor, range);
    expect(applyUrlLink(session, { url: "example.com", text: "the site" })).toEqual({ ok: true });
    expect(inline(editor)).toEqual([
      { type: "text", text: "See " },
      {
        type: "text",
        text: "the site",
        marks: [{ type: "link", attrs: expect.objectContaining({ href: "https://example.com" }) }],
      },
    ]);
    expect(editor.state.selection.from).toBe(range.from + "the site".length);
    typeText(editor, "!");
    expect(inline(editor).at(-1)).toEqual({ type: "text", text: "!" });
  });

  it("uses the address as the text when none is given", () => {
    const { editor, range } = withTrigger();
    applyUrlLink(openUrlLinkSession(editor, range), { url: "mailto:me@example.com", text: "  " });
    expect(text(editor)).toBe("me@example.com");
    expect(inline(editor)[0]!.marks?.[0]?.attrs?.href).toBe("mailto:me@example.com");
  });

  it("keeps the marks around the trigger and adds the link", () => {
    const editor = createEditor([
      {
        type: "paragraph",
        content: [{ type: "text", text: "/link", marks: [{ type: "bold" }] }],
      },
    ]);
    const session = openUrlLinkSession(editor, { from: 1, to: 6 });
    applyUrlLink(session, { url: "https://example.com", text: "x" });
    expect(
      inline(editor)[0]!
        .marks?.map((m) => m.type)
        .sort(),
    ).toEqual(["bold", "link"]);
  });

  it("is one undo: the typed /link comes back, with no link", () => {
    const { editor, range } = withTrigger("a ");
    const before = normalized(editor);
    applyUrlLink(openUrlLinkSession(editor, range), { url: "https://example.com", text: "x" });
    expect(editor.commands.undo()).toBe(true);
    expect(normalized(editor)).toEqual(before);
    expect(editor.commands.undo()).toBe(true); // the typing before it, not another link step
    expect(text(editor)).not.toContain("example");
  });

  it("refuses an unsafe address and leaves the document alone", () => {
    const { editor, range } = withTrigger();
    const before = normalized(editor);
    const session = openUrlLinkSession(editor, range);
    expect(applyUrlLink(session, { url: "javascript:alert(1)", text: "x" })).toEqual({
      ok: false,
      reason: "unsupported",
    });
    expect(normalized(editor)).toEqual(before);
  });

  it("refuses when the editor is read-only", () => {
    const { editor, range } = withTrigger();
    const session = openUrlLinkSession(editor, range);
    editor.setEditable(false);
    expect(applyUrlLink(session, { url: "https://example.com", text: "x" })).toEqual({
      ok: false,
      reason: "read-only",
    });
    expect(text(editor)).toBe("/link");
  });

  it("refuses when the trigger text was edited while the dialog was open", () => {
    const { editor, range } = withTrigger();
    const session = openUrlLinkSession(editor, range);
    editor.view.dispatch(editor.state.tr.insertText("X", range.from + 2));
    expect(session.isStale()).toBe(true);
    expect(applyUrlLink(session, { url: "https://example.com", text: "x" })).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(text(editor)).toBe("/lXink");
  });

  it("refuses when the trigger text was removed", () => {
    const { editor, range } = withTrigger();
    const session = openUrlLinkSession(editor, range);
    editor.view.dispatch(editor.state.tr.delete(range.from, range.to));
    expect(applyUrlLink(session, { url: "https://example.com", text: "x" }).ok).toBe(false);
    expect(text(editor)).toBe("");
  });

  it("follows the trigger when text is typed before or after it", () => {
    const { editor, range } = withTrigger("ab");
    const session = openUrlLinkSession(editor, range);
    editor.view.dispatch(editor.state.tr.insertText("123", 1)); // before
    editor.view.dispatch(editor.state.tr.insertText("!!", editor.state.doc.content.size - 1)); // after
    expect(session.currentRange()).toEqual({ from: range.from + 3, to: range.to + 3 });
    expect(applyUrlLink(session, { url: "https://example.com", text: "L" })).toEqual({ ok: true });
    expect(text(editor)).toBe("123abL!!");
  });

  it("refuses a stale or out-of-bounds range up front", () => {
    const editor = createEditor([paragraph("hi")]);
    expect(openUrlLinkSession(editor, { from: 5, to: 99 }).isStale()).toBe(true);
    expect(openUrlLinkSession(editor, { from: 2, to: 2 }).isStale()).toBe(true);
    editor.setEditable(false);
    expect(openUrlLinkSession(editor, { from: 1, to: 2 }).isStale()).toBe(true);
  });

  it("does not add a link inside a code block or inline code", () => {
    const block = createEditor([{ type: "codeBlock", content: [{ type: "text", text: "/link" }] }]);
    const blockSession = openUrlLinkSession(block, { from: 1, to: 6 });
    expect(applyUrlLink(blockSession, { url: "https://example.com", text: "x" })).toEqual({
      ok: false,
      reason: "no-link-here",
    });
    const code = createEditor([
      { type: "paragraph", content: [{ type: "text", text: "/link", marks: [{ type: "code" }] }] },
    ]);
    const codeSession = openUrlLinkSession(code, { from: 1, to: 6 });
    expect(applyUrlLink(codeSession, { url: "https://example.com", text: "x" })).toEqual({
      ok: false,
      reason: "no-link-here",
    });
    expect(text(code)).toBe("/link");
  });

  it("stops following the document after dispose", () => {
    const { editor, range } = withTrigger();
    const session = openUrlLinkSession(editor, range);
    session.dispose();
    expect(session.isStale()).toBe(true);
  });
});

function Harness({
  editor,
  onHost,
}: {
  editor: ReturnType<typeof createEditor>;
  onHost?: (h: ReturnType<typeof useEditorUrlLink>) => void;
}) {
  const host = useEditorUrlLink();
  onHost?.(host);
  return (
    <>
      <button
        type="button"
        onClick={() =>
          runEditorCommand(editor, "link", range(editor), { actions: { link: host.action } })
        }
      >
        open
      </button>
      {host.dialog}
    </>
  );
}

const range = (editor: ReturnType<typeof createEditor>) => ({
  from: editor.state.selection.from - 5,
  to: editor.state.selection.from,
});

function setupUi(before = "") {
  const editor = createEditor();
  if (before) typeText(editor, before);
  typeText(editor, "/link");
  render(<Harness editor={editor} />);
  return editor;
}

describe("useEditorUrlLink", () => {
  it("opens a labelled dialog, validates, and inserts the link with Enter", async () => {
    const editor = setupUi();
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    const url = await screen.findByLabelText("Address");
    await waitFor(() => expect(document.activeElement).toBe(url));
    await userEvent.type(url, "javascript:alert(1){Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Only http, https and mailto/);
    expect(url.getAttribute("aria-invalid")).toBe("true");
    expect(url.getAttribute("aria-describedby")).toBe(alert.id);
    expect(text(editor)).toBe("/link");

    await userEvent.clear(url);
    await userEvent.type(url, "example.com");
    await userEvent.type(screen.getByLabelText("Text"), "Example{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(text(editor)).toBe("Example");
    expect(inline(editor)[0]!.marks?.[0]?.attrs?.href).toBe("https://example.com");
  });

  it("leaves the document untouched on Cancel and on Escape", async () => {
    const editor = setupUi();
    const before = normalized(editor);
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    await userEvent.type(await screen.findByLabelText("Address"), "example.com");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(normalized(editor)).toEqual(before);

    await userEvent.click(screen.getByRole("button", { name: "open" }));
    await screen.findByLabelText("Address");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(normalized(editor)).toEqual(before);
  });

  it("blocks Add and inserts nothing when the trigger text changes under the dialog", async () => {
    const editor = setupUi();
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    await userEvent.type(await screen.findByLabelText("Address"), "example.com");
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText("Z", 3));
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/has changed/);
    const add = screen.getByRole("button", { name: "Add link" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await userEvent.keyboard("{Enter}");
    expect(text(editor)).toBe("/lZink");
  });

  it("blocks Add when the editor becomes read-only", async () => {
    const editor = setupUi();
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    await userEvent.type(await screen.findByLabelText("Address"), "example.com");
    act(() => editor.setEditable(false));
    expect((await screen.findByRole("alert")).textContent).toMatch(/read-only/);
    expect((screen.getByRole("button", { name: "Add link" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(text(editor)).toBe("/link");
  });

  it("closes without touching anything when the editor is destroyed", async () => {
    const editor = setupUi();
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    await screen.findByLabelText("Address");
    act(() => editor.destroy());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps a stable action and uses localized messages", async () => {
    const editor = createEditor();
    typeText(editor, "/link");
    const actions = new Set<unknown>();
    function Localized() {
      const host = useEditorUrlLink({ messages: { title: "Añadir enlace", submit: "Añadir" } });
      actions.add(host.action);
      return (
        <>
          <button type="button" onClick={() => host.action({ editor, range: range(editor) })}>
            open
          </button>
          {host.dialog}
        </>
      );
    }
    render(<Localized />);
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    expect(await screen.findByText("Añadir enlace")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Añadir" })).toBeTruthy();
    expect(screen.getByLabelText("Address")).toBeTruthy();
    expect(actions.size).toBe(1);
  });

  it("does not call the handler for a read-only editor's command run", () => {
    const editor = createEditor([paragraph("/link")], {}, false);
    const handler = vi.fn();
    expect(
      runEditorCommand(editor, "link", { from: 1, to: 6 }, { actions: { link: handler } }),
    ).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it("links selected text and edits an existing web link, while ignoring member mentions", () => {
    const editor = createEditor([paragraph("Read the guide now")]);
    editor.commands.setTextSelection({ from: 10, to: 15 });
    const session = openUrlLinkSessionForSelection(editor);
    expect(session).not.toBeNull();
    expect(session?.initialText).toBe("guide");
    expect(session?.initialUrl).toBe("");
    expect(applyUrlLink(session!, { url: "https://example.com/guide", text: "guide" })).toEqual({
      ok: true,
    });
    session?.dispose();

    // Placing the caret inside the existing link reopens it with both url and text prefilled.
    editor.commands.setTextSelection(12);
    const editing = openUrlLinkSessionForSelection(editor);
    expect(editing?.initialUrl).toBe("https://example.com/guide");
    expect(editing?.initialText).toBe("guide");
    editing?.dispose();

    // A member mention link is never treated as an editable web URL.
    const withMention = createEditor([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "@member",
            marks: [
              { type: "link", attrs: { href: "https://mention.rumik.invalid/v1/member/m_1" } },
            ],
          },
        ],
      },
    ]);
    withMention.commands.setTextSelection(3);
    expect(openUrlLinkSessionForSelection(withMention)).toBeNull();
  });

  it("refuses Mod+K over a selection across blocks or holding a mention, an image or code", () => {
    const across = createEditor([paragraph("First paragraph"), paragraph("Second paragraph")]);
    across.commands.setTextSelection({ from: 5, to: 25 });
    expect(openUrlLinkSessionForSelection(across)).toBeNull();

    const mixed = createEditor([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          {
            type: "text",
            text: "@member",
            marks: [
              { type: "link", attrs: { href: "https://mention.rumik.invalid/v1/member/m_1" } },
            ],
          },
          { type: "text", text: " and " },
          { type: "text", text: "code", marks: [{ type: "code" }] },
        ],
      },
    ]);
    mixed.commands.setTextSelection({ from: 2, to: 12 });
    expect(openUrlLinkSessionForSelection(mixed)).toBeNull();
    mixed.commands.setTextSelection({ from: 14, to: 20 });
    expect(openUrlLinkSessionForSelection(mixed)).toBeNull();

    const plain = createEditor([paragraph("Read the guide now")]);
    plain.commands.setTextSelection({ from: 3, to: 12 });
    expect(openUrlLinkSessionForSelection(plain)?.initialText).toBe("ad the gu");
  });
});
