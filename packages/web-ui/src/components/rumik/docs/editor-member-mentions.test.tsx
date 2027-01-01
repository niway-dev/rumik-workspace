import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { editorExtensions, markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import {
  extractMentions,
  mentionHref,
  rewriteMentionLabels,
  UNAVAILABLE_MENTION_NAME,
} from "@rumik/markdown/mentions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DocsInteractions } from "./editor-interactions";
import {
  buildMemberMentionEntries,
  createMemberMentionProvider,
  createMentionDirectory,
  createMentionDomHandlers,
  insertMemberMention,
  searchMemberMentions,
  type MemberDirectoryRow,
} from "./editor-member-mentions";
import { composeSuggestionProviders } from "./editor-suggestion-compose";
import { mockLayout, press, text, typeText } from "./editor-test-helpers";
import {
  defineSuggestionProvider,
  EditorSuggestionPopup,
  useEditorSuggestions,
  type SuggestionProvider,
} from "./editor-suggestions";

beforeAll(mockLayout);
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const row = (
  memberId: string,
  displayName: string,
  extra: Partial<MemberDirectoryRow> = {},
): MemberDirectoryRow => ({ memberId, displayName, status: "active", ...extra });

const ANA_RUIZ = row("m_ana_1", "Ana", { teams: ["Platform"], role: "admin" });
const ANA_TORRES = row("m_ana_2", "Ana", { teams: ["Design"], role: "member" });
const BEA = row("m_bea_3", "Beatriz Ñandú", { teams: ["Design"] });
const MEMBERS = [ANA_TORRES, BEA, ANA_RUIZ];

describe("what the picker offers", () => {
  it("lists active members only, with context that tells two Anas apart", () => {
    const entries = buildMemberMentionEntries([
      ...MEMBERS,
      row("m_gone", "Removed Person", { status: "removed" }),
      row("m_sus", "Suspended Person", { status: "suspended" }),
      row("bad id", "Bad Id"),
      row("m_blank", "   "),
      ANA_RUIZ, // a duplicate row
    ]);
    expect(entries.map((entry) => entry.memberId)).toEqual(["m_ana_1", "m_ana_2", "m_bea_3"]);
    const [ruiz, torres, bea] = entries;
    expect(ruiz).toMatchObject({ duplicateName: true, detail: "Platform · admin" });
    expect(torres).toMatchObject({ duplicateName: true, detail: "Design · member" });
    expect(bea).toMatchObject({ duplicateName: false });
  });

  it("tells apart two people whose context is identical by the end of their ids", () => {
    const entries = buildMemberMentionEntries([row("m_aaaa1111", "Ana"), row("m_bbbb2222", "Ana")]);
    expect(entries.map((entry) => entry.detail)).toEqual(["#1111", "#2222"]);
  });

  it("shows an email only when the host sent one, and never searches by it", () => {
    const entries = buildMemberMentionEntries([
      row("m_a", "Ana", { email: "ana@example.com" }),
      row("m_b", "Bea"),
    ]);
    expect(entries[0]!.detail).toBe("ana@example.com");
    expect(entries[1]!.detail).toBe("");
    expect(searchMemberMentions(entries, "example")).toEqual([]);
    expect(searchMemberMentions(entries, "ana@")).toEqual([]);
  });

  it("matches by name ignoring accents and case, prefixes first, and caps an empty query", () => {
    const entries = buildMemberMentionEntries([
      row("m1", "Maria Ana"),
      row("m2", "Ana Beltran"),
      row("m3", "Joana"),
      row("m4", "Beatriz Ñandú"),
    ]);
    expect(searchMemberMentions(entries, "an").map((entry) => entry.memberId)).toEqual([
      "m2", // starts with it
      "m1", // a word starts with it
      "m4", // contains it
      "m3",
    ]);
    expect(searchMemberMentions(entries, "nandu")).toHaveLength(1);
    expect(searchMemberMentions(entries, "", 2)).toHaveLength(2);
  });

  it("matches by username and shows it", () => {
    const entries = buildMemberMentionEntries([
      row("m1", "Maria Ana", { username: "mari" }),
      row("m2", "José Núñez", { username: "pepe", role: "member" }),
    ]);
    expect(searchMemberMentions(entries, "pep")).toMatchObject([
      { memberId: "m2", detail: "@pepe · member" },
    ]);
  });
});

let editorRef: Editor | null = null;

function Harness({
  providers,
  editable = true,
  content,
  onActivate,
}: {
  providers: SuggestionProvider[];
  editable?: boolean;
  content?: object;
  onActivate?: (target: { memberId: string | null }) => void;
}) {
  const editor = useEditor({
    extensions: [...editorExtensions, DocsInteractions],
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

afterEach(() => {
  cleanup();
  editorRef = null;
});

function setup(props: Parameters<typeof Harness>[0]) {
  const view = render(<Harness {...props} />);
  const editor = editorRef!;
  editor.commands.focus("end");
  const type = (value: string) => act(() => typeText(editor, value));
  const key = (name: string) => act(() => void press(editor, name));
  return { ...view, editor, type, key };
}

type Doc = { key: string; title: string };
const documents = (items: Doc[] = [{ key: "DOC-1", title: "Anatomy" }]): SuggestionProvider =>
  defineSuggestionProvider<Doc>({
    triggers: ["mention", "wiki"],
    label: "Documents",
    groupLabels: { docs: "Documents" },
    getItems: (query) =>
      items.filter((doc) => doc.title.toLowerCase().includes(query.toLowerCase())),
    toOption: (doc) => ({ id: doc.key, label: doc.title, meta: doc.key, group: "docs" }),
    onSelect: (doc, { editor, range }) => {
      editor
        .chain()
        .focus()
        .insertContentAt(range, { type: "wikiLink", attrs: { key: doc.key } })
        .run();
    },
  });

const people = (members: readonly MemberDirectoryRow[] = MEMBERS) =>
  createMemberMentionProvider({ getMembers: () => members });

const rows = () => screen.queryAllByRole("option");
const exported = (editor: Editor) =>
  prosemirrorToMarkdown({ frontmatter: null, content: editor.getJSON() as never });

describe("@ shows Documents and People together", () => {
  it("groups both, names each person with context, and keeps the list free of the others", () => {
    const { type } = setup({
      providers: [composeSuggestionProviders([documents(), people()], { triggers: ["mention"] })],
    });
    type("@Ana");
    expect(screen.getByRole("listbox", { name: "Mentions" })).toBeInTheDocument();
    expect(screen.getByText("Documents")).toBeInTheDocument();
    expect(screen.getByText("People")).toBeInTheDocument();
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toHaveTextContent("Anatomy");
    expect(rows()[1]).toHaveTextContent("Platform · admin");
    expect(rows()[2]).toHaveTextContent("Design · member");
    expect(screen.queryByText("Beatriz Ñandú")).toBeNull();
  });

  it("inserts the versioned link for the chosen Ana, replacing only the typed trigger", () => {
    const { editor, type, key } = setup({
      providers: [composeSuggestionProviders([documents(), people()], { triggers: ["mention"] })],
    });
    editor.commands.insertContent("Ask ");
    type("@Ana");
    key("ArrowDown");
    key("ArrowDown");
    key("Enter");

    expect(screen.queryByRole("listbox")).toBeNull();
    // The stored text is neutral: the picked name is not in the body.
    expect(text(editor)).toBe("Ask @member ");
    expect(extractMentions(editor.getJSON())).toEqual([
      { kind: "member", memberId: "m_ana_2", label: "@member", occurrences: 1 },
    ]);
    // Typing continues outside the link.
    typeText(editor, "ok");
    const nodes = editor.getJSON().content![0]!.content!;
    expect(nodes.at(-1)).toMatchObject({ text: " ok" });
    expect(nodes.at(-1)!.marks).toBeUndefined();
  });

  it("restores the typed text with one undo, right after typing", () => {
    // No clock games: the insertion is its own undo step even within the history's merge window.
    const { editor, type, key } = setup({ providers: [composeSuggestionProviders([people()])] });
    type("@Be");
    key("Enter");
    expect(extractMentions(editor.getJSON())).toHaveLength(1);
    act(() => void editor.commands.undo());
    expect(text(editor)).toBe("@Be");
    expect(extractMentions(editor.getJSON())).toEqual([]);
  });

  it("keeps the literal text when the menu is dismissed", () => {
    const { editor, type, key } = setup({ providers: [composeSuggestionProviders([people()])] });
    type("@Ana");
    key("Escape");
    expect(text(editor)).toBe("@Ana");
    expect(extractMentions(editor.getJSON())).toEqual([]);
  });

  it("lets [[ stay with the documents provider alone", () => {
    const docs = documents();
    const { type } = setup({
      providers: [composeSuggestionProviders([docs, people()], { triggers: ["mention"] }), docs],
    });
    type("[[Ana");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("Anatomy");
    expect(screen.queryByText("People")).toBeNull();
  });

  it("offers no person to a viewer whose directory excludes them, or in a read-only editor", () => {
    const hidden = setup({
      providers: [composeSuggestionProviders([people([BEA])])],
    });
    hidden.type("@Ana");
    expect(rows()).toHaveLength(0);
    expect(screen.queryByText("Platform · admin")).toBeNull();
    cleanup();

    const readOnly = setup({
      providers: [composeSuggestionProviders([people()])],
      editable: false,
    });
    expect(
      insertMemberMention(
        readOnly.editor,
        { from: 1, to: 1 },
        { memberId: "m_ana_1", name: "Ana" },
      ),
    ).toBe(false);
    expect(extractMentions(readOnly.editor.getJSON())).toEqual([]);
  });
});

describe("async and failing sources", () => {
  it("still shows People when Documents fails, and an error only when both fail", async () => {
    const failing = defineSuggestionProvider<Doc>({
      ...(documents() as unknown as SuggestionProvider<Doc>),
      getItems: () => Promise.reject(new Error("offline")),
    });
    const slowPeople = createMemberMentionProvider({
      getMembers: () => Promise.resolve(MEMBERS),
    });
    const first = setup({ providers: [composeSuggestionProviders([failing, slowPeople])] });
    first.type("@Be");
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent("Beatriz Ñandú");
    cleanup();

    const broken = createMemberMentionProvider({
      getMembers: () => Promise.reject(new Error("x")),
    });
    const second = setup({ providers: [composeSuggestionProviders([failing, broken])] });
    second.type("@Be");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Could not load"));
  });
});

describe("the stored form survives export, rename and reimport", () => {
  function writeWithBothAnas() {
    const { editor, type, key } = setup({ providers: [composeSuggestionProviders([people()])] });
    editor.commands.insertContent("Ping ");
    type("@Ana");
    key("Enter"); // Ana (Platform)
    typeText(editor, "and ");
    type("@Ana");
    key("ArrowDown");
    key("Enter"); // Ana (Design)
    typeText(editor, "today");
    return editor;
  }

  it("keeps two people named Ana distinct", () => {
    const markdown = exported(writeWithBothAnas());
    expect(markdown).toBe(
      `Ping [@member](${mentionHref("m_ana_1")}) and [@member](${mentionHref("m_ana_2")}) today\n`,
    );
    const again = markdownToProsemirror(markdown).content;
    expect(
      extractMentions(again).map((mention) => mention.kind === "member" && mention.memberId),
    ).toEqual(["m_ana_1", "m_ana_2"]);
    expect(prosemirrorToMarkdown(markdownToProsemirror(markdown))).toBe(markdown);
  });

  it("follows a rename for every reader without changing the link", () => {
    const stored = markdownToProsemirror(exported(writeWithBothAnas())).content;
    const renamed = [{ ...ANA_RUIZ, displayName: "Ana Ruiz" }, ANA_TORRES];
    const view = rewriteMentionLabels(stored, createMentionDirectory(renamed));
    expect(
      extractMentions(view).map((mention) => mention.kind === "member" && mention.label),
    ).toEqual(["@Ana Ruiz", "@Ana"]);
    expect(prosemirrorToMarkdown({ frontmatter: null, content: view })).toContain(
      `[@Ana Ruiz](${mentionHref("m_ana_1")})`,
    );
  });

  it("shows a reader who lost access, or never had it, the same neutral label and no name", () => {
    const stored = markdownToProsemirror(exported(writeWithBothAnas())).content;
    const reader = createMentionDirectory([ANA_TORRES]); // Ana (Platform) revoked or hidden
    const view = rewriteMentionLabels(stored, reader);
    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: view });
    expect(markdown).toContain(`[@${UNAVAILABLE_MENTION_NAME}](${mentionHref("m_ana_1")})`);
    expect(markdown).toContain(`[@Ana](${mentionHref("m_ana_2")})`);

    const removed = createMentionDirectory([{ ...ANA_RUIZ, status: "removed" }, ANA_TORRES]);
    expect(rewriteMentionLabels(stored, removed)).toEqual(view);
    expect(rewriteMentionLabels(stored, createMentionDirectory([ANA_TORRES, BEA]))).toEqual(view);
  });

  it("never grants anything: the stored document has no field beyond text, marks and the link", () => {
    const json = JSON.stringify(writeWithBothAnas().getJSON());
    expect(json).not.toMatch(/grant|notify|subscribe|member":|userId/i);
  });
});

describe("activating a mention", () => {
  const link = (href: string, label: string) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: label, marks: [{ type: "link", attrs: { href } }] }],
      },
    ],
  });

  it("never navigates and reports the member id only", () => {
    const onActivate = vi.fn();
    setup({
      providers: [],
      editable: false,
      onActivate,
      content: link(mentionHref("m_ana_1"), "@Ana"),
    });
    const anchor = document.querySelector("a")!;
    expect(fireEvent.click(anchor)).toBe(false); // preventDefault was called
    expect(fireEvent(anchor, new MouseEvent("auxclick", { bubbles: true, cancelable: true }))).toBe(
      false,
    );
    expect(onActivate).toHaveBeenCalledWith({ memberId: "m_ana_1" });
  });

  it("treats an unknown version as neutral and leaves ordinary links alone", () => {
    const onActivate = vi.fn();
    setup({
      providers: [],
      editable: false,
      onActivate,
      content: link("https://mention.rumik.invalid/v2/person/x", "@Someone"),
    });
    expect(fireEvent.click(document.querySelector("a")!)).toBe(false);
    expect(onActivate).toHaveBeenCalledWith({ memberId: null });
    cleanup();

    const other = vi.fn();
    setup({
      providers: [],
      editable: false,
      onActivate: other,
      content: link("https://example.com/", "site"),
    });
    expect(fireEvent.click(document.querySelector("a")!)).toBe(true);
    expect(other).not.toHaveBeenCalled();
  });
});
