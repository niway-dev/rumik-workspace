import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { editorExtensions } from "@rumik/markdown";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildTagCatalog,
  extractInlineTags,
  filterDocsByTag,
  mergeDocTags,
  type TagDocRow,
  type TagSources,
} from "./doc-tags";
import { DocsInteractions } from "./editor-interactions";
import {
  DocTagHighlights,
  findTagRanges,
  readInlineTags,
  readTagRanges,
  setTagClickHandler,
  TAG_ATTRIBUTE,
} from "./editor-tag-decorations";
import { commitTag, createTagMenu } from "./editor-tag-menu";
import {
  createCommandProvider,
  EditorSuggestionPopup,
  useEditorSuggestions,
} from "./editor-suggestions";
import { defaultTriggers } from "./editor-triggers";
import { mockLayout, press, text, typeText } from "./editor-test-helpers";

beforeAll(mockLayout);
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const docRows: TagDocRow[] = [
  { id: "open", tags: ["Manual"], inlineTags: [] },
  { id: "other", tags: ["launch"], inlineTags: ["roadmap"] },
  { id: "private", tags: ["secret"] },
];
const readable = (row: TagDocRow) => row.id !== "private";

let editorRef: Editor | null = null;
let sources: TagSources;
const clicks: string[] = [];

function Harness({
  content,
  editable = true,
  commands = false,
}: {
  content?: unknown;
  editable?: boolean;
  commands?: boolean;
}) {
  const menu = createTagMenu({ getSources: () => sources });
  const editor = useEditor({
    extensions: [
      ...editorExtensions,
      DocsInteractions.configure({
        triggers: [
          ...(commands ? defaultTriggers().filter((t) => t.id === "command") : []),
          ...menu.triggers,
        ],
      }),
      DocTagHighlights.configure({ onTagClick: (tag) => clicks.push(tag) }),
    ],
    content: (content as never) ?? { type: "doc", content: [{ type: "paragraph" }] },
    editable,
    immediatelyRender: true,
  });
  editorRef = editor;
  const suggestions = useEditorSuggestions(
    editor,
    commands ? [createCommandProvider(), ...menu.providers] : menu.providers,
  );
  return (
    <>
      <EditorContent editor={editor} />
      <EditorSuggestionPopup menu={suggestions} />
    </>
  );
}

function setup(content?: unknown, editable = true, commands = false) {
  // A bare block becomes the body of a one-block document.
  if (content && (content as { type?: string }).type !== "doc") {
    content = { type: "doc", content: [content] };
  }
  sources = {
    docs: docRows,
    canRead: readable,
    current: { docId: "open", inlineTags: [] },
  };
  const view = render(<Harness content={content} editable={editable} commands={commands} />);
  const editor = editorRef!;
  editor.commands.focus("end");
  return {
    ...view,
    editor,
    type: (value: string) => act(() => typeText(editor, value)),
    key: (name: string) => {
      let handled = false;
      act(() => {
        handled = press(editor, name);
      });
      return handled;
    },
  };
}

const p = (value: string) => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const labelsShown = () => screen.queryAllByRole("option").map((option) => option.textContent ?? "");

afterEach(() => {
  cleanup();
  editorRef = null;
  clicks.length = 0;
});

describe("the # menu", () => {
  it("opens after # and a first character, lists visible tags and never an unreadable doc's", () => {
    const { type } = setup();
    type("#");
    expect(screen.queryByRole("listbox")).toBeNull();
    type("l");
    expect(screen.getByRole("listbox", { name: "Tags" })).toBeInTheDocument();
    const shown = labelsShown().join("|");
    expect(shown).toContain("#launch");
    expect(shown).toContain("New tag “l”");
    expect(shown).not.toContain("secret");
  });

  it("does not open for headings, hex colors, issue numbers, emails or URLs", () => {
    const { type, editor } = setup();
    type("## ");
    expect(screen.queryByRole("listbox")).toBeNull();
    for (const sample of ["x #ff00aa", "x #123", "me@x.io#a", "https://x.dev/#top"]) {
      editor.commands.clearContent();
      type(sample);
      expect(screen.queryByRole("listbox"), sample).toBeNull();
    }
  });

  it("commits #tag with one trailing space and leaves everything else of the text alone", () => {
    const { type, key, editor } = setup();
    type("Ship it #lau");
    expect(key("Enter")).toBe(true);
    expect(text(editor)).toBe("Ship it #launch ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
  });

  it("offers an explicit new value and inserts exactly what was typed", () => {
    const { type, key, editor } = setup();
    type("#Brand-New");
    expect(labelsShown().at(-1)).toBe("New tag “Brand-New”");
    key("ArrowUp");
    key("Enter");
    expect(text(editor)).toBe("#Brand-New ");
  });

  it("reflects a tag typed in the open doc at once, case-insensitively, with no duplicate", () => {
    const { type, key, editor } = setup();
    type("#Zebra ");
    type("and #zeb");
    const shown = labelsShown();
    expect(shown.filter((label) => label.toLowerCase().includes("zebra"))).toHaveLength(1);
    expect(shown[0]).toMatch(/^#Zebra/);
    key("Enter");
    expect(text(editor)).toBe("#Zebra and #Zebra ");
  });

  it("one undo restores the typed text and Escape keeps it", () => {
    const { type, key, editor } = setup();
    type("#lau");
    key("Enter");
    expect(text(editor)).toBe("#launch ");
    act(() => {
      editor.commands.undo();
    });
    expect(text(editor)).toBe("#lau");
    type("n");
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(text(editor)).toBe("#laun");
  });

  it("puts the caret past an existing space in the middle of text", () => {
    const { editor, type, key } = setup(p("one two"));
    act(() => {
      editor.commands.setTextSelection(4);
    });
    type(" #lau");
    expect(text(editor)).toBe("one #lau two");
    key("Enter");
    expect(text(editor)).toBe("one #launch two");
    expect(editor.state.selection.from).toBe(1 + "one #launch ".length);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("reads sources per query: a doc that stopped being readable disappears at once", () => {
    const { type, editor } = setup();
    type("#lau");
    expect(labelsShown().join("|")).toContain("#launch");
    sources = { ...sources, canRead: (row) => row.id === "open" };
    editor.commands.clearContent();
    type("#lau");
    expect(labelsShown().join("|")).not.toContain("#launch");
  });

  it("is hidden in a read-only editor", () => {
    const { editor } = setup(p("hello"), false);
    expect(editor.isEditable).toBe(false);
    expect(commitTag(editor, { from: 1, to: 3 }, "x")).toBe(false);
  });

  it("refuses to commit over text that is no longer the typed trigger", () => {
    const { editor } = setup(p("plain words"));
    expect(commitTag(editor, { from: 1, to: 6 }, "x")).toBe(false);
    expect(text(editor)).toBe("plain words");
  });

  it("/tag reopens the tag menu from the command menu", () => {
    const { type, key, editor } = setup(undefined, true, true);
    type("/tag");
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeInTheDocument();
    key("Enter");
    expect(text(editor)).toBe("#");
    type("lau");
    expect(screen.getByRole("listbox", { name: "Tags" })).toBeInTheDocument();
    key("Enter");
    expect(text(editor)).toBe("#launch ");
  });
});

describe("tag decoration", () => {
  it("paints each eligible range with its tag and leaves the text and JSON untouched", () => {
    const body = {
      type: "doc",
      content: [p("Review #launch with #Q3 and mail a@b.co"), p("#ff00aa #123 ## x")],
    };
    const { editor, container } = setup(body);
    const painted = Array.from(container.querySelectorAll(`[${TAG_ATTRIBUTE}]`)).map(
      (el) => el.textContent,
    );
    expect(painted).toEqual(["#launch", "#Q3"]);
    expect(JSON.stringify(editor.getJSON())).not.toContain("data-doc-tag");
    expect(readInlineTags(editor).map((entry) => entry.tag)).toEqual(["launch", "Q3"]);
  });

  it("never paints code, links or code blocks", () => {
    const body = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "#a", marks: [{ type: "code" }] },
            { type: "text", text: " " },
            {
              type: "text",
              text: "#b",
              marks: [{ type: "link", attrs: { href: "https://x.dev" } }],
            },
            { type: "text", text: " #c" },
          ],
        },
        { type: "codeBlock", content: [{ type: "text", text: "#d" }] },
      ],
    };
    const { container } = setup(body);
    expect(
      Array.from(container.querySelectorAll(`[${TAG_ATTRIBUTE}]`)).map((el) => el.textContent),
    ).toEqual(["#c"]);
  });

  it("stays equal to a full rescan through typing, deletion, marks, splits, joins and undo", () => {
    const { editor, type } = setup({
      type: "doc",
      content: [p("alpha #one beta"), p("gamma #two"), p("delta")],
    });
    const same = () =>
      expect(readTagRanges(editor)!.map(({ tag, from, to }) => ({ tag, from, to }))).toEqual(
        findTagRanges(editor.state.doc).map(({ tag, from, to }) => ({ tag, from, to })),
      );
    same();
    act(() => {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    });
    type(" #three #four");
    same();
    act(() => {
      editor.chain().setTextSelection({ from: 8, to: 12 }).setLink({ href: "https://x.dev" }).run();
    });
    same();
    expect(readInlineTags(editor).map((entry) => entry.tag)).not.toContain("one");
    act(() => {
      editor.chain().setTextSelection({ from: 8, to: 12 }).unsetLink().run();
    });
    same();
    expect(readInlineTags(editor).map((entry) => entry.tag)).toContain("one");
    act(() => {
      editor.chain().setTextSelection(3).splitBlock().run();
    });
    same();
    act(() => {
      editor.commands.deleteRange({ from: 1, to: 4 });
      editor.commands.undo();
    });
    same();
    act(() => {
      editor.chain().setTextSelection(2).setCodeBlock().run();
    });
    same();
    act(() => {
      editor.commands.setContent({ type: "doc", content: [p("fresh #start")] });
    });
    same();
    expect(readInlineTags(editor).map((entry) => entry.tag)).toEqual(["start"]);
  });

  it("derives a tag from the first typed occurrence and drops it with the last one", () => {
    const { editor } = setup(p("a #x and #X"));
    expect(readInlineTags(editor)).toEqual([{ tag: "x", key: "x", count: 2 }]);
    act(() => {
      editor.commands.setContent(p("a and"));
    });
    expect(readInlineTags(editor)).toEqual([]);
  });
});

describe("click to filter", () => {
  // Tiptap attaches `create` listeners on a later tick.
  const created = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

  it("reports the tag of a plain click on a decorated range and still lets the caret move", async () => {
    const { container } = setup(p("go #launch now"));
    await created();
    const span = container.querySelector(`[${TAG_ATTRIBUTE}]`)!;
    expect(fireEvent.click(span, { button: 0 })).toBe(true);
    expect(clicks).toEqual(["launch"]);
  });

  it("reports where the tag sits in the document", async () => {
    const { container, editor } = setup(p("go #launch now"));
    await created();
    const seen: unknown[] = [];
    setTagClickHandler(editor, (_tag, click) => seen.push(click));
    fireEvent.click(container.querySelector(`[${TAG_ATTRIBUTE}]`)!);
    expect(seen).toEqual([{ tag: "launch", from: 4, to: 11 }]);
  });

  it("ignores modifier clicks, non-primary buttons and clicks outside a tag", async () => {
    const { editor, container } = setup(p("go #launch now"));
    await created();
    const span = container.querySelector(`[${TAG_ATTRIBUTE}]`)!;
    fireEvent.click(span, { button: 0, shiftKey: true });
    fireEvent.click(span, { button: 0, metaKey: true });
    fireEvent.click(span, { button: 1 });
    fireEvent.click(editor.view.dom);
    expect(clicks).toEqual([]);
  });

  it("works in a read-only editor and follows a handler set after creation", async () => {
    const { editor, container } = setup(p("go #launch now"), false);
    await created();
    const later: string[] = [];
    setTagClickHandler(editor, (tag) => later.push(tag));
    fireEvent.click(container.querySelector(`[${TAG_ATTRIBUTE}]`)!);
    expect(later).toEqual(["launch"]);
    expect(clicks).toEqual([]);
  });

  it("stops listening when the editor is destroyed", async () => {
    const { editor, container } = setup(p("go #launch now"));
    await created();
    const span = container.querySelector(`[${TAG_ATTRIBUTE}]`)!;
    act(() => editor.destroy());
    fireEvent.click(span);
    expect(clicks).toEqual([]);
  });
});

describe("manual tags stay manual (AC7)", () => {
  const manual = Object.freeze(["Release"]);

  it("survives deleting every occurrence, undo and a Markdown mirror round trip", () => {
    const { editor } = setup(p("note #release #extra"));
    const derived = () => mergeDocTags(manual, readInlineTags(editor));
    expect(derived()).toEqual([
      { tag: "Release", key: "release", manual: true, inline: true },
      { tag: "extra", key: "extra", manual: false, inline: true },
    ]);
    act(() => {
      editor.commands.setContent(p("note"));
    });
    expect(derived()).toEqual([{ tag: "Release", key: "release", manual: true, inline: false }]);
    act(() => {
      editor.commands.undo();
    });
    expect(derived().map((entry) => entry.key)).toEqual(["release", "extra"]);
    expect(manual).toEqual(["Release"]);
  });

  it("is reproduced from the saved body, so a reload or an offline merge derives the same set", () => {
    const { editor } = setup(p("note #release #extra"));
    const saved = editor.getJSON();
    expect(extractInlineTags(saved).map((entry) => entry.tag)).toEqual(
      readInlineTags(editor).map((entry) => entry.tag),
    );
  });

  it("filters and lists by the union without ever touching doc.tags", () => {
    const rows: TagDocRow[] = [
      { id: "1", tags: ["Release"] },
      { id: "2", tags: [], inlineTags: ["release"] },
      { id: "3", tags: ["other"] },
    ];
    const frozen = Object.freeze(rows.map((row) => Object.freeze({ ...row })));
    expect(filterDocsByTag({ docs: frozen }, "RELEASE").map((row) => row.id)).toEqual(["1", "2"]);
    expect(buildTagCatalog({ docs: frozen })[0]).toMatchObject({ key: "release", docCount: 2 });
  });
});
