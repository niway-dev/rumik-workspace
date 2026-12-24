import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorHandle,
  type DescriptionEditorPort,
  type DescriptionEditorViewProps,
} from "./description-editor-view";
import type { DocOutlineEntry } from "./docs/doc-outline";

beforeAll(() => {
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

afterEach(() => vi.restoreAllMocks());

const heading = (level: number, text: string) => ({
  type: "heading",
  attrs: { level },
  content: text === "" ? undefined : [{ type: "text", text }],
});
const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const body = (...content: unknown[]) => ({ type: "doc", content });

function setup(props: Partial<DescriptionEditorViewProps> = {}) {
  const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({
    status: "saved",
    rev: 8,
  }));
  const onOutlineChange = vi.fn<(outline: DocOutlineEntry[]) => void>();
  const handle = createRef<DescriptionEditorHandle>();
  const ports: (DescriptionEditorPort | null)[] = [];
  const view = render(
    <DescriptionEditorView
      presentation="page"
      heading={null}
      ariaLabel="Doc body"
      body={{ rev: 3, content: body(paragraph("Intro")) }}
      onSave={onSave}
      onReload={async () => undefined}
      onNotify={() => {}}
      onOutlineChange={onOutlineChange}
      editorHandleRef={handle}
      onCollabPort={(port) => ports.push(port)}
      {...props}
    />,
  );
  const port = () => ports.filter((entry) => entry !== null).at(-1) as DescriptionEditorPort;
  return { onSave, onOutlineChange, handle, port, ...view };
}

const editor = async () => {
  const node = await screen.findByRole("textbox", { name: "Doc body" });
  await waitFor(() => expect(node).toHaveAttribute("contenteditable", "true"));
  return node;
};
/** jsdom puts every click at the start of the document: place the caret where the test means. */
const placeCaret = (port: DescriptionEditorPort, pos: number) => {
  const state = port.getState();
  const Selection = Object.getPrototypeOf(state.selection).constructor as {
    create(doc: unknown, anchor: number): typeof state.selection;
  };
  port.dispatch(state.tr.setSelection(Selection.create(state.doc, pos)));
};
/** ProseMirror's history merges edits made within 500 ms into one undo step. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 550));
const last = (mock: { mock: { calls: unknown[][] } }) =>
  mock.mock.calls.at(-1)?.[0] as DocOutlineEntry[];

describe("Docs page presentation", () => {
  it("marks the wrapper and gives the editable root its own class, while the field is unchanged", async () => {
    const page = setup();
    const root = await editor();
    expect(root.closest('[data-presentation="page"]')).not.toBeNull();
    expect(root.className).toContain("ProseMirror");
    expect(root.className.split(" ").length).toBeGreaterThan(1);
    page.unmount();

    setup({ presentation: "field" });
    const field = await editor();
    expect(field.closest('[data-presentation="field"]')).not.toBeNull();
    expect(field.closest('[data-presentation="page"]')).toBeNull();
    expect(
      field.className
        .split(" ")
        .every((name) =>
          ["tiptap", "ProseMirror", "ProseMirror-focused", "rumik-md"].includes(name),
        ),
    ).toBe(true);
  });

  it("is the default: no presentation prop means the bordered field", async () => {
    setup({ presentation: undefined });
    const root = await editor();
    expect(root.closest('[data-presentation="field"]')).not.toBeNull();
  });

  it("saves nothing when the page is only focused and left, empty or filled", async () => {
    const user = userEvent.setup();
    const empty = setup({ body: null });
    const root = await editor();
    await user.click(root);
    await act(async () => root.blur());
    expect(empty.onSave).not.toHaveBeenCalled();
    empty.unmount();

    const filled = setup();
    const again = await editor();
    await user.click(again);
    await user.tab();
    expect(filled.onSave).not.toHaveBeenCalled();
  });

  it("is read-only with its notice and shows no cue", async () => {
    setup({ readOnly: true, readOnlyNotice: "You can read this doc, not edit it." });
    const root = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "false"));
    expect(screen.getByText("You can read this doc, not edit it.")).toBeInTheDocument();
    expect(screen.queryByTestId("active-block-cue")).toBeNull();
  });
});

describe("Docs page keyboard focus", () => {
  const withNeighbors = (props: Partial<DescriptionEditorViewProps> = {}) => {
    const result = setup(props);
    return result;
  };

  it("takes focus from the element before it and gives it to the next one, with no trap", async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="Title" />
        <button type="button">Properties</button>
      </>,
    );
    const view = withNeighbors();
    const root = await editor();
    const after = document.createElement("button");
    after.textContent = "After";
    document.body.append(after);

    await user.click(screen.getByLabelText("Title"));
    await user.tab();
    expect(screen.getByRole("button", { name: "Properties" })).toHaveFocus();
    await user.tab();
    expect(root).toHaveFocus();
    await user.tab();
    expect(after).toHaveFocus();
    await user.tab({ shift: true });
    expect(root).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Properties" })).toHaveFocus();
    after.remove();
    view.unmount();
  });

  it("draws no accent bar in the normal themes, for the keyboard or the pointer", async () => {
    const user = userEvent.setup();
    withNeighbors();
    const root = await editor();
    expect(screen.queryByTestId("active-block-cue")).toBeNull();

    await user.tab();
    expect(root).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowLeft}");
    expect(screen.queryByTestId("active-block-cue")).toBeNull();

    await user.click(root);
    expect(screen.queryByTestId("active-block-cue")).toBeNull();
  });

  describe("under forced colors", () => {
    function forceColors() {
      const original = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query === "(forced-colors: active)",
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })) as unknown as typeof window.matchMedia;
      return () => {
        window.matchMedia = original;
      };
    }

    it("shows the Highlight cue for keyboard focus only, and hides it for a pointer", async () => {
      const restore = forceColors();
      try {
        const user = userEvent.setup();
        withNeighbors();
        const root = await editor();
        expect(screen.queryByTestId("active-block-cue")).toBeNull();

        await user.tab();
        expect(root).toHaveFocus();
        const cue = await screen.findByTestId("active-block-cue");
        expect(cue).toHaveAttribute("aria-hidden", "true");
        // The cue sits in the clearance before the text, never at a gutter-shifted position.
        expect(cue.style.left).toBe("-10px");

        await user.click(root);
        await waitFor(() => expect(screen.queryByTestId("active-block-cue")).toBeNull());

        await user.keyboard("{ArrowLeft}");
        expect(await screen.findByTestId("active-block-cue")).toBeInTheDocument();

        await act(async () => root.blur());
        await waitFor(() => expect(screen.queryByTestId("active-block-cue")).toBeNull());
      } finally {
        restore();
      }
    });

    it("keeps the cue out of the saved body", async () => {
      const restore = forceColors();
      try {
        const user = userEvent.setup();
        const { onSave } = withNeighbors();
        const root = await editor();
        await user.tab();
        await screen.findByTestId("active-block-cue");
        // An edit, so a save happens and its payload can be inspected.
        await user.keyboard("x");
        await user.tab();
        expect(root).not.toHaveFocus();
        await waitFor(() => expect(onSave).toHaveBeenCalled());
        expect(JSON.stringify(onSave.mock.calls.at(-1)![0].content)).not.toContain(
          "active-block-cue",
        );
      } finally {
        restore();
      }
    });
  });

  it("never shows the cue on the issue field presentation", async () => {
    const user = userEvent.setup();
    withNeighbors({ presentation: "field" });
    await editor();
    await user.tab();
    expect(screen.queryByTestId("active-block-cue")).toBeNull();
  });
});

describe("Docs page blank space", () => {
  it("puts the caret at the end when the blank area below the last line is clicked", async () => {
    const user = userEvent.setup();
    const { port, onSave } = setup({
      body: { rev: 3, content: body(paragraph("First"), paragraph("Last line")) },
    });
    const root = await editor();
    const wrap = root.closest('[data-presentation="page"]') as HTMLElement;
    await user.click(wrap);
    // Tiptap moves the caret on the next frame.
    await waitFor(() => expect(root).toHaveFocus());
    await waitFor(() => {
      const { selection, doc } = port().getState();
      expect(selection.empty).toBe(true);
      expect(selection.from).toBe(doc.content.size - 1);
    });
    await act(async () => root.blur());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("leaves a paragraph to type in after a closing rule, and a click below it adds none", async () => {
    const user = userEvent.setup();
    const { port, onSave } = setup({
      body: { rev: 3, content: body(paragraph("Before"), { type: "horizontalRule" }) },
    });
    const root = await editor();
    expect(port().getState().doc.lastChild?.type.name).toBe("paragraph");
    expect(port().getState().doc.childCount).toBe(3);
    await user.click(root.closest('[data-presentation="page"]') as HTMLElement);
    await waitFor(() => expect(root).toHaveFocus());
    expect(port().getState().doc.childCount).toBe(3);
    await user.keyboard("After");
    expect(port().getState().doc.lastChild?.textContent).toBe("After");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does nothing for a reader", async () => {
    const user = userEvent.setup();
    const { port } = setup({
      readOnly: true,
      body: { rev: 3, content: body(paragraph("Before"), { type: "horizontalRule" }) },
    });
    const root = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "false"));
    await user.click(root.closest('[data-presentation="page"]') as HTMLElement);
    expect(port().getState().doc.childCount).toBe(3);
  });

  it("leaves a click on the field presentation to the browser", async () => {
    const user = userEvent.setup();
    const { port } = setup({
      presentation: "field",
      body: { rev: 3, content: body(paragraph("Before"), { type: "horizontalRule" }) },
    });
    const root = await editor();
    await user.click(root.closest('[data-presentation="field"]') as HTMLElement);
    expect(port().getState().doc.childCount).toBe(3);
  });
});

describe("Docs live outline", () => {
  const duplicates = body(
    heading(2, "Plan"),
    paragraph("Body"),
    heading(2, "Plan"),
    heading(3, ""),
    heading(1, "End"),
  );

  it("tells the headings once the body loads, listing duplicates and skipping empty ones", async () => {
    const { onOutlineChange } = setup({ body: { rev: 3, content: duplicates } });
    await editor();
    await waitFor(() => expect(onOutlineChange).toHaveBeenCalled());
    expect(last(onOutlineChange)).toEqual([
      { level: 2, text: "Plan", index: 0 },
      { level: 2, text: "Plan", index: 1 },
      { level: 1, text: "End", index: 3 },
    ]);
  });

  it("tells an empty outline for a body with no headings", async () => {
    const { onOutlineChange } = setup();
    await editor();
    await waitFor(() => expect(onOutlineChange).toHaveBeenCalled());
    expect(last(onOutlineChange)).toEqual([]);
  });

  it("follows typing, undo and a remote step without a save, and ignores selection moves", async () => {
    const user = userEvent.setup();
    const { onOutlineChange, onSave, port } = setup({
      body: { rev: 3, content: body(heading(2, "Plan"), paragraph("Text")) },
    });
    const root = await editor();
    await waitFor(() => expect(onOutlineChange).toHaveBeenCalledTimes(1));

    // Typing at the end of the heading.
    await user.click(root.querySelector("h2") as HTMLElement);
    act(() => placeCaret(port(), 5));
    await pause();
    await user.keyboard("s");
    await waitFor(() =>
      expect(last(onOutlineChange)).toEqual([{ level: 2, text: "Plans", index: 0 }]),
    );

    // A selection move tells nothing new.
    const calls = onOutlineChange.mock.calls.length;
    act(() => placeCaret(port(), 2));
    act(() => placeCaret(port(), 7));
    expect(onOutlineChange.mock.calls.length).toBe(calls);

    // Undo restores the old name.
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() =>
      expect(last(onOutlineChange)).toEqual([{ level: 2, text: "Plan", index: 0 }]),
    );

    // A step that arrives from another writer goes through the port, like the OT layer's.
    await act(async () => {
      const state = port().getState();
      const pos = state.doc.child(0).nodeSize;
      port().dispatch(
        state.tr.insert(
          pos,
          state.schema.nodes.heading!.create({ level: 1 }, state.schema.text("Remote")),
        ),
      );
    });
    await waitFor(() =>
      expect(last(onOutlineChange)).toEqual([
        { level: 2, text: "Plan", index: 0 },
        { level: 1, text: "Remote", index: 1 },
      ]),
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("tells nothing when a change leaves the headings alone", async () => {
    const user = userEvent.setup();
    const { onOutlineChange, port } = setup({
      body: { rev: 3, content: body(heading(2, "Plan"), paragraph("Text")) },
    });
    const root = await editor();
    await waitFor(() => expect(onOutlineChange).toHaveBeenCalledTimes(1));
    await user.click(root.querySelector("p") as HTMLElement);
    act(() => placeCaret(port(), 11));
    await user.keyboard(" more");
    expect(root.querySelector("p")?.textContent).toBe("Text more");
    expect(onOutlineChange).toHaveBeenCalledTimes(1);
  });

  it("tells the newest body's headings after a reload", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => ({ status: "conflict" as const }));
    const { onOutlineChange } = setup({
      body: { rev: 3, content: body(heading(1, "Mine")) },
      onSave,
      onReload: async () => ({ rev: 4, content: body(heading(1, "Theirs"), heading(2, "Theirs")) }),
    });
    const root = await editor();
    await user.click(root.querySelector("h1") as HTMLElement);
    await user.keyboard("!");
    await act(async () => root.blur());
    await user.click(await screen.findByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(last(onOutlineChange)).toEqual([
        { level: 1, text: "Theirs", index: 0 },
        { level: 2, text: "Theirs", index: 1 },
      ]),
    );
  });
});

describe("Docs outline reveal", () => {
  it("scrolls to the heading of that index, even when two share a name, and puts the caret in it", async () => {
    const scrolled: (string | null)[] = [];
    const scrolledTo: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this);
      scrolled.push(this.textContent);
    };
    const { handle, port, onSave } = setup({
      body: {
        rev: 3,
        content: body(heading(2, "Plan"), paragraph("a"), heading(2, "Plan"), paragraph("b")),
      },
    });
    const root = await editor();
    let result = false;
    act(() => {
      result = handle.current?.revealHeading(1) ?? false;
    });
    expect(result).toBe(true);
    expect(scrolledTo.at(-1)).toBe(root.querySelectorAll("h2")[1]);
    const { selection } = port().getState();
    expect(selection.$from.parent.type.name).toBe("heading");
    expect(selection.from).toBe(
      port().getState().doc.child(0).nodeSize + port().getState().doc.child(1).nodeSize + 1,
    );

    act(() => {
      handle.current?.revealHeading(0);
    });
    expect(scrolledTo.at(-1)).toBe(root.querySelectorAll("h2")[0]);
    await act(async () => root.blur());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("answers false for a heading that no longer exists", async () => {
    const { handle } = setup({ body: { rev: 3, content: body(heading(1, "Only")) } });
    await editor();
    expect(handle.current?.revealHeading(5)).toBe(false);
  });

  it("scrolls without moving the caret in a read-only page", async () => {
    const scrolledTo: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this);
    };
    const { handle } = setup({
      readOnly: true,
      body: { rev: 3, content: body(heading(1, "Only")) },
    });
    const root = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "false"));
    act(() => {
      expect(handle.current?.revealHeading(0)).toBe(true);
    });
    expect(scrolledTo.at(-1)).toBe(root.querySelector("h1"));
  });

  it("hides the empty-page hint during IME composition and over empty non-paragraph blocks, and allows text selection", async () => {
    const { port } = setup({ body: null });
    const root = await editor();
    expect(screen.getByTestId("empty-page-hint")).toBeInTheDocument();
    expect(root.closest("[data-selectable]")).not.toBeNull();

    fireEvent.compositionStart(root);
    await waitFor(() => expect(screen.queryByTestId("empty-page-hint")).toBeNull());
    fireEvent.compositionEnd(root);
    await waitFor(() => expect(screen.getByTestId("empty-page-hint")).toBeInTheDocument());

    act(() => {
      const state = port().getState();
      const headingNode = state.schema.nodes.heading!.create({ level: 1 });
      port().dispatch(state.tr.replaceWith(0, state.doc.content.size, headingNode));
    });
    await waitFor(() => expect(screen.queryByTestId("empty-page-hint")).toBeNull());
  });
});

describe("the editor port", () => {
  it("reports typed text to its listeners, and not a switch to read-only and back", async () => {
    const user = userEvent.setup();
    const onCollabPort = vi.fn<(port: DescriptionEditorPort | null) => void>();
    const view = (readOnly: boolean) => (
      <DescriptionEditorView
        presentation="page"
        heading={null}
        ariaLabel="Doc body"
        body={{ rev: 3, content: body(paragraph("Intro")) }}
        onSave={async () => ({ status: "saved", rev: 4 })}
        onReload={async () => undefined}
        onNotify={() => {}}
        onCollabPort={onCollabPort}
        readOnly={readOnly}
      />
    );
    const { rerender } = render(view(false));
    const root = await editor();
    const port = onCollabPort.mock.calls.at(-1)?.[0] as DescriptionEditorPort;
    const changed = vi.fn();
    port.onUpdate(changed);

    rerender(view(true));
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "false"));
    rerender(view(false));
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "true"));
    expect(changed).not.toHaveBeenCalled();

    await user.click(root);
    await user.keyboard("x");
    expect(changed).toHaveBeenCalled();
  });
});
