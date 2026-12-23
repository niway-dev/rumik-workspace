import { describe, expect, it, vi } from "vitest";
import { beforeAll } from "vitest";
import { buildCommandItems, runEditorCommand, type EditorCommandId } from "./editor-commands";
import { getSuggestionController } from "./editor-interactions";
import {
  blocks,
  createEditor,
  mockLayout,
  normalized,
  paragraph,
  press,
  text,
  typeText,
  types,
} from "./editor-test-helpers";

beforeAll(mockLayout);

const ids = (editor: ReturnType<typeof createEditor>, options = {}) =>
  buildCommandItems(editor, options).map((item) => item.id);

/** Types `/query` into an empty paragraph and returns the range the menu would replace. */
function withTrigger(query = "") {
  const editor = createEditor();
  typeText(editor, `/${query}`);
  const to = editor.state.selection.from;
  return { editor, range: { from: to - query.length - 1, to } };
}

/** What typing the shortcut produces, for comparison with the menu. */
function typed(shortcut: string, extra = "") {
  const editor = createEditor();
  typeText(editor, shortcut + extra);
  return editor;
}

describe("menu commands equal their typed shortcuts", () => {
  it.each([
    ["heading-1", "# "],
    ["heading-2", "## "],
    ["heading-3", "### "],
    ["heading-4", "#### "],
    ["heading-5", "##### "],
    ["heading-6", "###### "],
    ["bulleted-list", "- "],
    ["numbered-list", "1. "],
    ["quote", "> "],
  ] as [EditorCommandId, string][])("%s", (id, shortcut) => {
    const { editor, range } = withTrigger("x");
    expect(runEditorCommand(editor, id, range)).toBe(true);
    expect(text(editor)).toBe("");
    expect(normalized(editor)).toEqual(normalized(typed(shortcut)));
  });

  it("to-do list equals - [ ] ", () => {
    const { editor, range } = withTrigger("todo");
    expect(runEditorCommand(editor, "todo-list", range)).toBe(true);
    expect(normalized(editor)).toEqual(normalized(typed("- [ ] ")));
  });

  it("code block equals a typed fence", () => {
    const { editor, range } = withTrigger("code");
    expect(runEditorCommand(editor, "code-block", range)).toBe(true);
    expect(types(editor)).toEqual(["codeBlock"]);
    expect(normalized(editor)).toEqual(normalized(typed("``` ")));
  });

  it("leaves the typed text alone when the conversion is refused", () => {
    const editor = createEditor();
    typeText(editor, "x");
    editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: false });
    typeText(editor, "/lst");
    const to = editor.state.selection.from;
    const before = JSON.stringify(editor.getJSON());
    // A list cannot be made inside a table cell here, so the whole command is refused.
    expect(runEditorCommand(editor, "bulleted-list", { from: to - 4, to })).toBe(false);
    expect(JSON.stringify(editor.getJSON())).toBe(before);
  });

  it("divider inserts a rule and leaves a paragraph to keep writing in", () => {
    const { editor, range } = withTrigger("div");
    runEditorCommand(editor, "divider", range);
    expect(blocks(editor).map((node) => node.type)).toEqual(["horizontalRule", "paragraph"]);
    expect(text(editor)).toBe("");
  });

  it("text turns a heading, a list item and a quote back into a paragraph", () => {
    for (const shortcut of ["## ", "- ", "> ", "1. "]) {
      const editor = typed(shortcut);
      typeText(editor, "/te");
      const to = editor.state.selection.from;
      runEditorCommand(editor, "text", { from: to - 3, to });
      expect(types(editor)).toEqual(["paragraph"]);
      expect(text(editor)).toBe("");
    }
  });

  it("table inserts a 2 × 2 table with a header row and one paragraph per cell", () => {
    const { editor, range } = withTrigger("table");
    runEditorCommand(editor, "table", range);
    const table = blocks(editor).find((node) => node.type === "table");
    expect(table?.content).toHaveLength(2);
    expect(table?.content?.[0]?.content?.map((cell) => cell.type)).toEqual([
      "tableHeader",
      "tableHeader",
    ]);
    expect(table?.content?.[1]?.content?.every((cell) => cell.type === "tableCell")).toBe(true);
    for (const row of table?.content ?? []) {
      for (const cell of row.content ?? [])
        expect(cell.content?.map((n) => n.type)).toEqual(["paragraph"]);
    }
  });

  it("table puts the caret in the first header cell", () => {
    const { editor, range } = withTrigger("table");
    runEditorCommand(editor, "table", range);
    typeText(editor, "Name");
    const table = blocks(editor).find((node) => node.type === "table");
    expect(table?.content?.[0]?.content?.[0]?.content?.[0]?.content?.[0]?.text).toBe("Name");
  });

  it("Tab moves through the cells, Shift+Tab goes back and Tab in the last cell adds a row", () => {
    const { editor, range } = withTrigger("table");
    runEditorCommand(editor, "table", range);
    const rows = () => blocks(editor).find((node) => node.type === "table")?.content ?? [];
    const cellIndex = () => {
      const { $from } = editor.state.selection;
      return [$from.index(1), $from.index(2)];
    };
    for (const expected of [
      [0, 1],
      [1, 0],
      [1, 1],
    ]) {
      expect(press(editor, "Tab")).toBe(true);
      expect(cellIndex()).toEqual(expected);
    }
    expect(press(editor, "Tab", { shift: true })).toBe(true);
    expect(cellIndex()).toEqual([1, 0]);
    press(editor, "Tab");
    expect(rows()).toHaveLength(2);
    expect(press(editor, "Tab")).toBe(true);
    expect(rows()).toHaveLength(3);
    expect(cellIndex()).toEqual([2, 0]);
  });

  it("callout wraps the block in a note callout", () => {
    const { editor, range } = withTrigger("note");
    runEditorCommand(editor, "callout", range);
    expect(blocks(editor)[0]).toMatchObject({ type: "callout", attrs: { kind: "note" } });
  });

  it("replaces only the trigger range and keeps the text around it", () => {
    const editor = createEditor([paragraph("before ")]);
    typeText(editor, "/h1");
    // Not at the block start, so it is not a trigger; commit still replaces exactly the given range.
    const to = editor.state.selection.from;
    runEditorCommand(editor, "heading-1", { from: to - 3, to });
    expect(blocks(editor)[0]).toMatchObject({ type: "heading", attrs: { level: 1 } });
    expect(text(editor)).toBe("before ");
  });

  it("is one undo step that restores the typed trigger text", () => {
    // History merges edits made within 500 ms; a writer picks from a menu later than that.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { editor, range } = withTrigger("head");
      vi.setSystemTime(Date.now() + 2000);
      runEditorCommand(editor, "heading-2", range);
      expect(types(editor)).toEqual(["heading"]);
      editor.commands.undo();
      expect(types(editor)).toEqual(["paragraph"]);
      expect(text(editor)).toBe("/head");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a stale range without touching the document", () => {
    const { editor } = withTrigger("x");
    const before = JSON.stringify(editor.getJSON());
    expect(runEditorCommand(editor, "heading-1", { from: 500, to: 600 })).toBe(false);
    expect(runEditorCommand(editor, "heading-1", { from: 3, to: 1 })).toBe(false);
    expect(JSON.stringify(editor.getJSON())).toBe(before);
  });
});

describe("which entries are valid", () => {
  it("lists block commands at the start of a paragraph, without Text", () => {
    const editor = createEditor();
    const list = ids(editor);
    expect(list).toContain("heading-1");
    expect(list).toContain("heading-6");
    expect(list).toContain("table");
    expect(list).not.toContain("text");
  });

  it("hides a conversion to the block the caret is already in", () => {
    const editor = createEditor([{ type: "heading", attrs: { level: 2 }, content: [] }]);
    editor.commands.setTextSelection(1);
    const list = ids(editor);
    expect(list).not.toContain("heading-2");
    expect(list).toContain("heading-1");
    expect(list).toContain("text");
  });

  it("hides what a table cell cannot hold", () => {
    const editor = createEditor();
    editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
    const list = ids(editor);
    expect(list).not.toContain("table");
    expect(list).not.toContain("divider");
    expect(list).not.toContain("bulleted-list");
    expect(list).not.toContain("code-block");
  });

  it("offers nothing, and does nothing, in a read-only editor", () => {
    const editor = createEditor([paragraph("/h")], {}, false);
    expect(ids(editor)).toEqual([]);
    expect(runEditorCommand(editor, "heading-1", { from: 1, to: 3 })).toBe(false);
    expect(text(editor)).toBe("/h");
  });

  it("shows an action only when the host handles it or its trigger exists", () => {
    const editor = createEditor();
    expect(ids(editor)).not.toContain("new-document");
    expect(ids(editor)).not.toContain("link");
    expect(ids(editor)).not.toContain("image-url");
    expect(ids(editor)).not.toContain("tag");

    expect(ids(editor, { triggerIds: ["mention", "tag"] })).toEqual(
      expect.arrayContaining(["link-document", "mention-person", "tag"]),
    );
    expect(ids(editor, { actions: { "new-document": vi.fn(), link: vi.fn() } })).toEqual(
      expect.arrayContaining(["new-document", "link"]),
    );
  });

  it("localizes names, descriptions and aliases", () => {
    const editor = createEditor();
    const [heading] = buildCommandItems(editor, {
      labels: { "heading-1": { label: "Título 1", aliases: ["encabezado"] } },
    }).filter((item) => item.id === "heading-1");
    expect(heading).toMatchObject({ label: "Título 1", aliases: ["encabezado"], syntax: "# " });
  });
});

describe("actions", () => {
  it("hands the trigger range to the host and does not edit the document itself", () => {
    const { editor, range } = withTrigger("new");
    const action = vi.fn();
    expect(
      runEditorCommand(editor, "new-document", range, { actions: { "new-document": action } }),
    ).toBe(true);
    expect(action).toHaveBeenCalledWith({ editor, range });
    expect(text(editor)).toBe("/new");
  });

  it("reopens the @ and # pickers by typing their character in place of the trigger", () => {
    const doc = withTrigger("doc");
    runEditorCommand(doc.editor, "link-document", doc.range);
    expect(text(doc.editor)).toBe("@");
    const tag = withTrigger("tag");
    const controller = getSuggestionController(tag.editor);
    runEditorCommand(tag.editor, "tag", tag.range);
    expect(text(tag.editor)).toBe("#");
    // `/tag` opens the tag picker immediately without waiting for a first character,
    // while a bare typed `#` in prose still waits for `minQuery: 1`.
    expect(controller?.getSession()?.trigger.id).toBe("tag");
  });

  it("undoes a slash command in one step even right after typing", () => {
    const { editor, range } = withTrigger("h2");
    runEditorCommand(editor, "heading-2", range);
    expect(types(editor)).toEqual(["heading"]);
    editor.commands.undo();
    expect(types(editor)).toEqual(["paragraph"]);
    expect(text(editor)).toBe("/h2");
  });
});
