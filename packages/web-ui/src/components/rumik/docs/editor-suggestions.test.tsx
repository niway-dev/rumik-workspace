import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { editorExtensions } from "@rumik/markdown";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DocsInteractions, getSuggestionController } from "./editor-interactions";
import { mockLayout, press, text, typeText, types } from "./editor-test-helpers";
import {
  createCommandProvider,
  defineSuggestionProvider,
  EditorSuggestionPopup,
  useEditorSuggestions,
  type SuggestionProvider,
} from "./editor-suggestions";
import { expectOverlayContract } from "../../../testing";

beforeAll(mockLayout);

type DocItem = { key: string; title: string; folder: string };
const DOCS: DocItem[] = [
  { key: "DOC-1", title: "Runbook", folder: "Ops" },
  { key: "DOC-2", title: "Runbook", folder: "Handbook" },
  { key: "DOC-3", title: "Plan", folder: "Ops" },
];

/** A `@` provider the way Layer 3 would write one: key-addressed, replaces only the trigger range. */
function documentProvider(getItems?: SuggestionProvider<DocItem>["getItems"]): SuggestionProvider {
  return defineSuggestionProvider<DocItem>({
    triggers: ["mention", "wiki"],
    label: "Documents",
    getItems:
      getItems ??
      ((query) => DOCS.filter((doc) => doc.title.toLowerCase().includes(query.toLowerCase()))),
    toOption: (doc) => ({
      id: doc.key,
      label: doc.title,
      description: doc.folder,
      meta: doc.key,
      group: "docs",
    }),
    onSelect: (doc, { editor, range }) => {
      editor
        .chain()
        .focus()
        .insertContentAt(range, { type: "wikiLink", attrs: { key: doc.key } })
        .run();
    },
    groupLabels: { docs: "Documents" },
  });
}

let editorRef: Editor | null = null;

function Harness({
  providers,
  editable = true,
}: {
  providers: SuggestionProvider[];
  editable?: boolean;
}) {
  const editor = useEditor({
    extensions: [...editorExtensions, DocsInteractions],
    content: { type: "doc", content: [{ type: "paragraph" }] },
    editable,
    immediatelyRender: true,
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

const providers = () => [createCommandProvider(), documentProvider()];

function setup(list: SuggestionProvider[] = providers(), editable = true) {
  const view = render(<Harness providers={list} editable={editable} />);
  const editor = editorRef!;
  editor.commands.focus("end");
  const type = (value: string) => act(() => typeText(editor, value));
  const key = (name: string, modifiers = {}) => {
    let handled = false;
    act(() => {
      handled = press(editor, name, modifiers);
    });
    return handled;
  };
  return { ...view, editor, type, key };
}

const options = () => screen.queryAllByRole("option");
const labels = () =>
  options().map(
    (option) => within(option).getByText(/./, { selector: "span > span:first-child" }).textContent,
  );
const active = () => options().find((option) => option.getAttribute("aria-selected") === "true");

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  editorRef = null;
  vi.restoreAllMocks();
});

describe("the / command menu", () => {
  it("keeps the keyboard contract", async () => {
    const { editor, type } = setup();
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/docs/editor-picker.tsx",
      trigger: () => editor.view.dom,
      open: () => type("/"),
      typesInTrigger: true,
      hidesWhileComposing: true,
      overlay: () => screen.queryByRole("listbox"),
    });
  });

  it("opens on / with grouped, named options and keeps focus in the editor", () => {
    const { editor, type } = setup();
    expect(screen.queryByRole("listbox")).toBeNull();
    type("/");
    const list = screen.getByRole("listbox", { name: "Commands" });
    expect(
      within(list)
        .getAllByRole("group")
        .map((group) => group.getAttribute("aria-labelledby"))
        .every(Boolean),
    ).toBe(true);
    expect(within(list).getByText("Text", { selector: "div" })).toBeInTheDocument();
    expect(options().length).toBeGreaterThan(10);
    expect(labels()).toContain("Heading 1");
    expect(editor.view.dom).toHaveAttribute("aria-haspopup", "listbox");
    expect(editor.view.dom).toHaveAttribute("aria-controls", list.id);
    expect(editor.view.dom).toHaveAttribute("aria-activedescendant", active()!.id);
    expect(
      options().filter((option) => option.getAttribute("aria-selected") === "true"),
    ).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent(/\d+ results/);
  });

  it("filters by name, alias and syntax as the writer types", () => {
    const { type } = setup();
    type("/head");
    expect(labels().every((name) => name.startsWith("Heading"))).toBe(true);
    expect(labels()).toHaveLength(6);
    type("ing 2");
    expect(labels()).toEqual(["Heading 2"]);
  });

  it("matches an alias and shows 'No results' for nothing", () => {
    const { type } = setup();
    type("/checkbox");
    expect(labels()).toEqual(["To-do list"]);
    type("zzz");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("No results");
    expect(screen.getAllByText("No results").length).toBeGreaterThan(0);
  });

  it("moves with the arrow keys, wraps at both ends, and scrolls the row into view", () => {
    const { type, key, editor } = setup();
    type("/head");
    expect(active()).toHaveTextContent("Heading 1");
    expect(key("ArrowDown")).toBe(true);
    expect(active()).toHaveTextContent("Heading 2");
    expect(editor.view.dom).toHaveAttribute("aria-activedescendant", active()!.id);
    key("ArrowUp");
    key("ArrowUp");
    expect(active()).toHaveTextContent("Heading 6");
    key("ArrowDown");
    expect(active()).toHaveTextContent("Heading 1");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("commits the active option on Enter, replacing only the trigger text, undoably", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { type, key, editor } = setup();
      act(() => typeText(editor, "x"));
      editor.commands.setTextSelection(1);
      editor.commands.clearContent();
      type("/head");
      key("ArrowDown");
      vi.setSystemTime(Date.now() + 2000);
      expect(key("Enter")).toBe(true);
      expect(editor.getJSON().content?.[0]).toMatchObject({ type: "heading", attrs: { level: 2 } });
      expect(text(editor)).toBe("");
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(editor.view.dom).not.toHaveAttribute("aria-haspopup");
      act(() => {
        editor.commands.undo();
      });
      expect(text(editor)).toBe("/head");
    } finally {
      vi.useRealTimers();
    }
  });

  it("commits by pointer without taking focus from the editor", () => {
    const { type, editor } = setup();
    type("/todo");
    const option = screen.getByRole("option", { name: /To-do list/ });
    const popup = option.closest("[data-editor-suggestion-popup]")!;
    // Mouse down must not blur the editor: the popup cancels the default focus change.
    expect(fireEvent.mouseDown(popup)).toBe(false);
    act(() => {
      fireEvent.click(option);
    });
    expect(editor.getJSON().content?.[0]?.type).toBe("taskList");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("follows pointer movement and a click on another row commits that row", () => {
    const { type, editor } = setup();
    type("/head");
    const third = screen.getByRole("option", { name: /Heading 3/ });
    act(() => {
      fireEvent.mouseMove(third);
    });
    expect(active()).toHaveTextContent("Heading 3");
    act(() => {
      fireEvent.click(third);
    });
    expect(editor.getJSON().content?.[0]).toMatchObject({ type: "heading", attrs: { level: 3 } });
  });

  it("dismisses on Escape, keeps the typed text, and does not take Escape otherwise", () => {
    const { type, key, editor } = setup();
    expect(key("Escape")).toBe(false);
    type("/head");
    expect(key("Escape")).toBe(true);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(text(editor)).toBe("/head");
    expect(editor.view.dom).not.toHaveAttribute("aria-haspopup");
    type("i");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(key("Escape")).toBe(false);
  });

  it("lets Enter and the arrows through when there is nothing to choose", () => {
    const { type, key, editor } = setup();
    type("/zzzz");
    const before = editor.state.doc.childCount;
    key("ArrowDown");
    key("Enter");
    // The menu used neither key: Enter reached the editor and split the block.
    expect(text(editor)).toBe("/zzzz");
    expect(editor.state.doc.childCount).toBe(before + 1);
  });

  it("never opens in a read-only editor, and closes when the editor becomes read-only", () => {
    const readOnly = setup(providers(), false);
    act(() => typeText(readOnly.editor, "/"));
    expect(screen.queryByRole("listbox")).toBeNull();
    cleanup();

    const { editor, type } = setup();
    type("/h");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    act(() => editor.setEditable(false));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("hides entries the current block cannot take", () => {
    const { editor, type } = setup();
    act(() => {
      editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
    });
    type("/");
    expect(labels()).not.toContain("Table");
    expect(labels()).not.toContain("Divider");
    expect(labels()).toContain("Heading 1".replace("Heading 1", "Text"));
  });

  it("runs a host action for entries that need another surface, and closes", () => {
    const action = vi.fn();
    const { type, key, editor } = setup([
      createCommandProvider({ actions: { "new-document": action } }),
    ]);
    type("/new");
    expect(labels()).toEqual(["New document"]);
    key("Enter");
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]![0].range).toEqual({ from: 1, to: 5 });
    expect(text(editor)).toBe("/new");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("localizes names and group labels", () => {
    const { type } = setup([
      createCommandProvider({
        label: "Comandos",
        labels: { "heading-1": { label: "Título 1", aliases: ["encabezado"] } },
        groupLabels: { text: "Texto" },
      }),
    ]);
    type("/encab");
    expect(screen.getByRole("listbox", { name: "Comandos" })).toBeInTheDocument();
    expect(labels()).toEqual(["Título 1"]);
    expect(screen.getByText("Texto")).toBeInTheDocument();
  });
});

describe("a document provider on @ and [[", () => {
  it("opens with Documents, shows title, folder and key, and inserts the key only", () => {
    const { type, key, editor } = setup();
    editor.commands.insertContent("See ");
    type("@Run");
    expect(screen.getByRole("listbox", { name: "Documents" })).toBeInTheDocument();
    expect(options()).toHaveLength(2);
    expect(options()[0]).toHaveTextContent("Ops");
    expect(options()[0]).toHaveTextContent("DOC-1");
    expect(options()[1]).toHaveTextContent("Handbook");
    key("ArrowDown");
    key("Enter");
    expect(JSON.stringify(editor.getJSON())).toContain('"key":"DOC-2"');
    expect(text(editor)).toBe("See ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("serves [[ with the same provider", () => {
    const { type } = setup();
    type("[[Pla");
    expect(options()).toHaveLength(1);
  });

  it("has no menu for a trigger nobody serves", () => {
    const { type } = setup([createCommandProvider()]);
    type("@Run");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("async results", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it("announces loading, then shows results", async () => {
    const pending = deferred<DocItem[]>();
    const { type } = setup([documentProvider(() => pending.promise)]);
    type("@R");
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
    expect(screen.queryByRole("listbox")).toBeNull();
    await act(async () => pending.resolve(DOCS.slice(0, 1)));
    expect(options()).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("1 result");
  });

  it("drops a slow answer to an earlier query, and aborts it", async () => {
    const first = deferred<DocItem[]>();
    const second = deferred<DocItem[]>();
    const signals: AbortSignal[] = [];
    const queue = [first, second];
    const { type } = setup([
      documentProvider((_query, { signal }) => {
        signals.push(signal);
        return queue.shift()!.promise;
      }),
    ]);
    type("@R");
    type("u");
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
    await act(async () => second.resolve([DOCS[2]!]));
    await act(async () => first.resolve([DOCS[0]!, DOCS[1]!]));
    expect(options()).toHaveLength(1);
    expect(options()[0]).toHaveTextContent("Plan");
  });

  it("drops an answer after the caret moved away, the menu was dismissed, or the text changed", async () => {
    const late = deferred<DocItem[]>();
    const { type, editor, key } = setup([documentProvider(() => late.promise)]);
    type("@R");
    key("Escape");
    await act(async () => late.resolve(DOCS));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(options()).toHaveLength(0);

    editor.commands.setTextSelection(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows an error state and never commits it", async () => {
    const failing = deferred<DocItem[]>();
    const { type, key, editor } = setup([documentProvider(() => failing.promise)]);
    type("@R");
    await act(async () => failing.reject(new Error("offline")));
    expect(screen.getByRole("status")).toHaveTextContent("Could not load results");
    key("Enter");
    expect(text(editor)).toBe("@R");
    expect(JSON.stringify(editor.getJSON())).not.toContain("wikiLink");
  });

  it("does not trap Enter while results load", () => {
    const pending = deferred<DocItem[]>();
    const { type, key, editor } = setup([documentProvider(() => pending.promise)]);
    type("@R");
    const before = editor.state.doc.childCount;
    key("Enter");
    expect(text(editor)).toBe("@R");
    expect(editor.state.doc.childCount).toBe(before + 1);
  });

  it("shows an empty state when the provider finds nothing", async () => {
    const { type } = setup([documentProvider(async () => [])]);
    type("@zz");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("No results"));
  });

  it("treats a provider that throws as an error, not a crash", () => {
    const { type } = setup([
      documentProvider(() => {
        throw new Error("boom");
      }),
    ]);
    type("@R");
    expect(screen.getByRole("status")).toHaveTextContent("Could not load results");
  });
});

describe("placement near the viewport edges", () => {
  const POPUP = { width: 320, height: 300 };

  function arrange(
    caret: { left: number; top: number; bottom: number },
    viewport = { width: 1000, height: 800 },
  ) {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: viewport.width });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: viewport.height });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const isPopup = this.hasAttribute("data-editor-suggestion-popup");
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          width: isPopup ? POPUP.width : 0,
          height: isPopup ? POPUP.height : 0,
          toJSON() {},
        } as DOMRect;
      },
    );
    const { type, editor, key } = setup();
    vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({ ...caret, right: caret.left });
    return { type, editor, key };
  }

  const popup = () => document.querySelector<HTMLElement>("[data-editor-suggestion-popup]")!;

  it("opens below the caret with room", () => {
    const { type } = arrange({ left: 100, top: 100, bottom: 120 });
    type("/");
    expect(popup().dataset.side).toBe("below");
    expect(popup().style.top).toBe("126px");
    expect(popup().style.left).toBe("100px");
  });

  it("flips above near the bottom edge", () => {
    const { type } = arrange({ left: 100, top: 760, bottom: 780 });
    type("/");
    expect(popup().dataset.side).toBe("above");
    expect(popup().style.top).toBe(`${760 - 6 - POPUP.height}px`);
  });

  it("shifts left near the right edge and right near the left edge", () => {
    const right = arrange({ left: 990, top: 100, bottom: 120 });
    right.type("/");
    expect(popup().style.left).toBe(`${1000 - POPUP.width - 8}px`);
    cleanup();
    vi.restoreAllMocks();
    const left = arrange({ left: -20, top: 100, bottom: 120 });
    left.type("/");
    expect(popup().style.left).toBe("8px");
  });

  it("repositions when the window resizes", () => {
    const { type } = arrange({ left: 100, top: 200, bottom: 220 });
    type("/");
    expect(popup().dataset.side).toBe("below");
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 300 });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(popup().dataset.side).toBe("above");
  });

  it("removes the popup from the page when the menu closes", () => {
    const { type, key } = arrange({ left: 100, top: 100, bottom: 120 });
    type("/");
    expect(popup()).not.toBeNull();
    key("Escape");
    expect(document.querySelector("[data-editor-suggestion-popup]")).toBeNull();
  });

  it("shows a side example beside the menu only when viewport width permits", () => {
    const { type } = arrange({ left: 100, top: 100, bottom: 120 }, { width: 1280, height: 800 });
    type("/");
    expect(document.querySelector("[data-editor-suggestion-example]")).not.toBeNull();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 380 });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(document.querySelector("[data-editor-suggestion-example]")).toBeNull();
  });
});

describe("cleanup", () => {
  it("removes the ARIA attributes and the key handler when the host unmounts", () => {
    const { type, editor, unmount } = setup();
    type("/");
    expect(editor.view.dom).toHaveAttribute("aria-haspopup", "listbox");
    const controller = getSuggestionController(editor)!;
    unmount();
    expect(editor.view.dom).not.toHaveAttribute("aria-haspopup");
    expect(controller.handleKey("Enter")).toBe(false);
  });

  it("still types normally with no menu open", () => {
    const { type, editor } = setup();
    type("plain **bold** text");
    expect(types(editor)).toEqual(["paragraph"]);
  });
});
