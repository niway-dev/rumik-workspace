/**
 * The privacy contract of member mentions: the body stores an id and the neutral `@member`, never a
 * display name, and names appear only as a view of the reader's own directory.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  editorExtensions,
  exportDocMarkdown,
  markdownToProsemirror,
  prosemirrorToMarkdown,
} from "@rumik/markdown";
import {
  extractMentions,
  mentionHref,
  neutralizeMentionLabels,
  NEUTRAL_MENTION_LABEL,
  UNAVAILABLE_MENTION_NAME,
} from "@rumik/markdown/mentions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DocsInteractions } from "./editor-interactions";
import {
  createMemberMentionProvider,
  createMentionDirectory,
  createMentionDomHandlers,
  insertMemberMention,
  type MemberDirectoryRow,
} from "./editor-member-mentions";
import {
  findMentionRanges,
  MemberMentionView,
  setMentionViewDirectory,
} from "./editor-member-mention-view";
import { composeSuggestionProviders } from "./editor-suggestion-compose";
import { mockLayout, press, text, typeText } from "./editor-test-helpers";
import {
  EditorSuggestionPopup,
  useEditorSuggestions,
  type SuggestionProvider,
} from "./editor-suggestions";

beforeAll(mockLayout);
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  editorRef = null;
});

const row = (
  memberId: string,
  displayName: string,
  extra: Partial<MemberDirectoryRow> = {},
): MemberDirectoryRow => ({ memberId, displayName, status: "active", ...extra });

const SECRET = row("m_secret", "Zelda Hiddenname");
const ANA = row("m_ana", "Ana Ruiz");
const ALL = [ANA, SECRET];

let editorRef: Editor | null = null;

function Harness({
  providers = [],
  editable = true,
  content,
  directory,
  onActivate,
}: {
  providers?: SuggestionProvider[];
  editable?: boolean;
  content?: object;
  directory?: ReturnType<typeof createMentionDirectory>;
  onActivate?: (target: { memberId: string | null }) => void;
}) {
  const editor = useEditor({
    extensions: [
      ...editorExtensions,
      DocsInteractions,
      MemberMentionView.configure(directory ? { directory } : {}),
    ],
    content: content ?? { type: "doc", content: [{ type: "paragraph" }] },
    editable,
    immediatelyRender: true,
    editorProps: { handleDOMEvents: createMentionDomHandlers({ onActivate }) },
  });
  editorRef = editor;
  const menu = useEditorSuggestions(editor, providers);
  return (
    <>
      <EditorContent editor={editor} />
      <EditorSuggestionPopup menu={menu} />
    </>
  );
}

function setup(props: Parameters<typeof Harness>[0] = {}) {
  const view = render(<Harness {...props} />);
  const editor = editorRef!;
  editor.commands.focus("end");
  return {
    ...view,
    editor,
    type: (value: string) => act(() => typeText(editor, value)),
    key: (name: string) => act(() => void press(editor, name)),
  };
}

const stored = (...members: string[]) => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: members.flatMap((memberId) => [
        {
          type: "text",
          text: NEUTRAL_MENTION_LABEL,
          marks: [{ type: "link", attrs: { href: mentionHref(memberId) } }],
        },
        { type: "text", text: " " },
      ]),
    },
  ],
});

const shown = () =>
  [...document.querySelectorAll("[data-rumik-mention]")].map((e) => e.textContent);

describe("a newly inserted mention never stores the member's name", () => {
  function pickZelda() {
    const people = createMemberMentionProvider({ getMembers: () => ALL });
    const s = setup({ providers: [composeSuggestionProviders([people])] });
    s.editor.commands.insertContent("Ping ");
    s.type("@Zelda");
    s.key("Enter");
    s.type("now");
    return s.editor;
  }

  it("keeps the name out of the raw JSON, the Markdown export and the mirror file", () => {
    const editor = pickZelda();
    const json = editor.getJSON();
    expect(JSON.stringify(json)).not.toMatch(/zelda|hiddenname/i);
    expect(extractMentions(json)).toEqual([
      { kind: "member", memberId: "m_secret", label: NEUTRAL_MENTION_LABEL, occurrences: 1 },
    ]);

    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: json });
    expect(markdown).toBe(`Ping [@member](${mentionHref("m_secret")}) now\n`);
    const mirror = exportDocMarkdown({ id: "doc_1", title: "Notes" }, json);
    expect(mirror).not.toMatch(/zelda|hiddenname/i);
    expect(mirror).toContain(`[@member](${mentionHref("m_secret")})`);
  });

  it("reimports to the same document, and the id is all that identifies the member", () => {
    const json = pickZelda().getJSON();
    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: json });
    const again = markdownToProsemirror(markdown);
    expect(extractMentions(again.content)).toEqual(extractMentions(json));
    expect(prosemirrorToMarkdown(again)).toBe(markdown);
  });

  it("stores the same bytes for a member who is later renamed or hidden", () => {
    const editor = pickZelda();
    const savedJson = JSON.stringify(editor.getJSON());
    const savedMarkdown = prosemirrorToMarkdown({ frontmatter: null, content: editor.getJSON() });

    // Renamed, then removed, then hidden from this reader: the view changes, the saved body does not.
    for (const directory of [
      createMentionDirectory([{ ...SECRET, displayName: "Zelda Renamed" }]),
      createMentionDirectory([{ ...SECRET, status: "removed" }]),
      createMentionDirectory([ANA]),
    ]) {
      act(() => setMentionViewDirectory(editor, directory));
      expect(JSON.stringify(editor.getJSON())).toBe(savedJson);
      expect(prosemirrorToMarkdown({ frontmatter: null, content: editor.getJSON() })).toBe(
        savedMarkdown,
      );
    }
    expect(neutralizeMentionLabels(markdownToProsemirror(savedMarkdown).content)).toEqual(
      markdownToProsemirror(savedMarkdown).content,
    );
  });

  it("is ignored when the host passes a name to the helper directly", () => {
    const { editor } = setup();
    expect(
      insertMemberMention(editor, { from: 1, to: 1 }, { memberId: "m_ana", name: "Ana Ruiz" }),
    ).toBe(true);
    expect(JSON.stringify(editor.getJSON())).not.toContain("Ana");
    expect(text(editor)).toBe("@member ");
  });
});

describe("one undo right after inserting, with no clock involved", () => {
  it("restores the typed query, on real timers, within the history merge window", () => {
    const people = createMemberMentionProvider({ getMembers: () => ALL });
    const { editor, type, key } = setup({ providers: [composeSuggestionProviders([people])] });
    editor.commands.insertContent("Hi ");
    type("@Zel");
    key("Enter"); // milliseconds after the last keystroke
    expect(extractMentions(editor.getJSON())).toHaveLength(1);

    act(() => void editor.commands.undo());
    expect(text(editor)).toBe("Hi @Zel");
    expect(extractMentions(editor.getJSON())).toEqual([]);
    expect(JSON.stringify(editor.getJSON())).not.toMatch(/zelda/i);
  });

  it("does not swallow the text typed before the mention into the same step", () => {
    const { editor } = setup();
    editor.commands.insertContent("Hello @Ze");
    const to = editor.state.selection.from;
    act(() => void insertMemberMention(editor, { from: to - 3, to }, { memberId: "m_secret" }));
    act(() => void editor.commands.undo());
    expect(text(editor)).toBe("Hello @Ze");
  });
});

describe("a reader sees names from their own directory, and the body stays as it was", () => {
  it("paints the current name, so a rename shows without a saved change", () => {
    const { editor } = setup({
      content: stored("m_ana"),
      directory: createMentionDirectory([ANA]),
    });
    const content = editor.getJSON(); // the body as the schema normalizes it
    expect(shown()).toEqual(["@Ana Ruiz"]);

    act(() =>
      setMentionViewDirectory(
        editor,
        createMentionDirectory([{ ...ANA, displayName: "Ana Vega" }]),
      ),
    );
    expect(shown()).toEqual(["@Ana Vega"]);
    expect(editor.getJSON()).toEqual(content);
    expect(prosemirrorToMarkdown({ frontmatter: null, content: editor.getJSON() })).not.toContain(
      "Vega",
    );
  });

  it("shows hidden, removed, unknown and unsupported mentions the very same way, with no id", () => {
    const directory = createMentionDirectory([ANA, { ...SECRET, status: "removed" }]);
    const content = stored("m_secret", "m_never_existed");
    content.content[0]!.content!.push({
      type: "text",
      text: "@Someone",
      marks: [{ type: "link", attrs: { href: "https://mention.rumik.invalid/v9/person/x" } }],
    });
    setup({ content, directory });
    const neutral = `@${UNAVAILABLE_MENTION_NAME}`;
    expect(shown()).toEqual([neutral, neutral, neutral]);
    for (const element of document.querySelectorAll("[data-rumik-mention]")) {
      expect(element.getAttribute("data-mention-state")).toBe("unavailable");
      expect(element.hasAttribute("data-mention-member")).toBe(false);
    }
    expect(document.body.innerHTML).not.toMatch(/Zelda|Hiddenname/);
  });

  it("treats an editor with no directory as everything unavailable", () => {
    setup({ content: stored("m_ana") });
    expect(shown()).toEqual([`@${UNAVAILABLE_MENTION_NAME}`]);
  });

  it("works in a read-only editor and never rewrites what would be saved", () => {
    const { editor } = setup({
      content: stored("m_ana", "m_secret"),
      editable: false,
      directory: createMentionDirectory([ANA]),
    });
    const content = structuredClone(editor.getJSON());
    expect(shown()).toEqual(["@Ana Ruiz", `@${UNAVAILABLE_MENTION_NAME}`]);
    expect(editor.getJSON()).toEqual(content);
    expect(exportDocMarkdown({ id: "doc_1" }, editor.getJSON())).not.toMatch(/Ana Ruiz|Zelda/);
  });

  it("hides the stored text from the page and from assistive technology", () => {
    setup({ content: stored("m_ana"), directory: createMentionDirectory([ANA]) });
    const source = document.querySelector('[aria-hidden="true"]');
    expect(source?.textContent).toBe(NEUTRAL_MENTION_LABEL);
  });

  it("does not paint a mention inside a code span, or plain @Ana text", () => {
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "@Ana plain " },
            {
              type: "text",
              text: "@member",
              marks: [{ type: "link", attrs: { href: mentionHref("m_ana") } }, { type: "code" }],
            },
          ],
        },
      ],
    };
    const { editor } = setup({ content, directory: createMentionDirectory([ANA]) });
    expect(shown()).toEqual([]);
    expect(findMentionRanges(editor.state.doc)).toEqual([]);
  });

  it("makes one range of a mention the writer partly bolded", () => {
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "@mem",
              marks: [{ type: "link", attrs: { href: mentionHref("m_ana") } }],
            },
            {
              type: "text",
              text: "ber",
              marks: [{ type: "link", attrs: { href: mentionHref("m_ana") } }, { type: "bold" }],
            },
          ],
        },
      ],
    };
    const { editor } = setup({ content, directory: createMentionDirectory([ANA]) });
    expect(findMentionRanges(editor.state.doc)).toHaveLength(1);
    expect(shown()).toEqual(["@Ana Ruiz"]);
  });
});

describe("activating a painted mention", () => {
  it("never navigates, reports an id for a visible member and null for anyone else", () => {
    const onActivate = vi.fn();
    setup({
      content: stored("m_ana", "m_secret"),
      editable: false,
      directory: createMentionDirectory([ANA]),
      onActivate,
    });
    const [visible, hidden] = [...document.querySelectorAll("[data-rumik-mention]")];
    expect(fireEvent.click(visible!)).toBe(false); // preventDefault was called
    expect(fireEvent.click(hidden!)).toBe(false);
    expect(
      fireEvent(hidden!, new MouseEvent("auxclick", { bubbles: true, cancelable: true })),
    ).toBe(false);
    expect(onActivate.mock.calls.map(([target]) => target)).toEqual([
      { memberId: "m_ana" },
      { memberId: null },
      { memberId: null },
    ]);
  });
});

describe("editing next to a painted mention", () => {
  it("removes the whole mention with one Backspace or one Delete", () => {
    const { editor, key } = setup({
      content: stored("m_ana"),
      directory: createMentionDirectory([ANA]),
    });
    // "@member" is 7 characters, then a space.
    act(() => void editor.commands.setTextSelection(8));
    key("Backspace"); // the caret sits after the mention's last character
    expect(extractMentions(editor.getJSON())).toEqual([]);
    expect(text(editor)).toBe(" ");

    act(() => void editor.commands.setContent(stored("m_ana")));
    act(() => void editor.commands.setTextSelection(1));
    key("Delete");
    expect(extractMentions(editor.getJSON())).toEqual([]);
  });

  it("leaves Backspace alone in a read-only editor", () => {
    const { editor, key } = setup({
      content: stored("m_ana"),
      editable: false,
      directory: createMentionDirectory([ANA]),
    });
    const content = structuredClone(editor.getJSON());
    act(() => void editor.commands.setTextSelection(8));
    key("Backspace");
    expect(editor.getJSON()).toEqual(content);
  });
});
