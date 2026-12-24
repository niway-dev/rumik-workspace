import { DOCS_TOUR_MARKDOWN } from "@rumik/domain/docs";
import { markdownToProsemirror } from "@rumik/markdown";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { Profiler } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissDocsTour,
  resetDocsTour,
  useDocsTourStart,
  useForgetGoneDocsTour,
  type DocsTourHost,
} from "../../../lib/docs-tour";
import type { DescriptionEditorPort } from "../description-editor-view";
import { CommandRegistryProvider, useCommandHandler } from "../command-registry";
import { DocsLanding, type DocsLandingExplorer } from "./docs-landing";
import { DocsTourDone, DocsTourStrip } from "./docs-tour";
import { createEditor, destroyEditors, mockLayout, typeText } from "./editor-test-helpers";

const KEY = "rumik.docs.tour.w1.m1";
/** What the live region says once the count reaches four here. */
const FINISHED =
  "4 of 4 tried. That is all of Docs. Write privately, link the work, publish when it is ready.";

const tourEditor = () => createEditor(markdownToProsemirror(DOCS_TOUR_MARKDOWN).content.content);

const portOf = (editor: Editor) =>
  ({
    getState: () => editor.state,
    onUpdate: (listener: () => void) => {
      editor.on("update", listener);
      return () => editor.off("update", listener);
    },
  }) as unknown as DescriptionEditorPort;

/** Ticks or unticks the boxes at these places, as a click on the checkbox does. */
function tick(editor: Editor, places: number[], checked = true): void {
  const positions: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "taskItem") positions.push(pos);
  });
  act(() => {
    let tr = editor.state.tr;
    for (const place of places) tr = tr.setNodeAttribute(positions[place]!, "checked", checked);
    editor.view.dispatch(tr);
  });
}

beforeAll(mockLayout);
beforeEach(() => {
  localStorage.clear();
  resetDocsTour();
});
afterEach(() => {
  cleanup();
  destroyEditors();
  localStorage.clear();
  resetDocsTour();
  vi.restoreAllMocks();
});

type StripProps = Partial<Parameters<typeof DocsTourStrip>[0]> & { editor?: Editor };

function strip(overrides: StripProps = {}) {
  const { editor, ...props } = overrides;
  return (
    <DocsTourStrip
      workspaceId="w1"
      memberId="m1"
      docId="d1"
      port={editor === undefined ? null : portOf(editor)}
      rev={1}
      {...props}
    />
  );
}

/** One port per editor, as the editor view hands it out. */
function mountStrip(overrides: StripProps = {}) {
  const editor = overrides.editor ?? tourEditor();
  const port = portOf(editor);
  const element = (more: StripProps = {}) => strip({ port, ...overrides, editor, ...more });
  const view = render(element());
  return { ...view, editor, port, element };
}

const count = () => screen.queryByRole("status")?.textContent;
const skip = () => screen.queryByRole("button", { name: "Skip the tour" });

describe("the tour strip", () => {
  beforeEach(() => localStorage.setItem(KEY, "d1"));

  it("counts the ticked boxes of the live text, both ways", () => {
    const { editor } = mountStrip();
    expect(count()).toBe("0 of 4 tried");
    tick(editor, [0, 2]);
    expect(count()).toBe("2 of 4 tried");
    tick(editor, [0], false);
    expect(count()).toBe("1 of 4 tried");
  });

  it("stops at four when the writer adds boxes of their own", () => {
    const { editor } = mountStrip();
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: "taskList",
        content: [{ type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph" }] }],
      });
    });
    tick(editor, [0, 1, 2, 3]);
    expect(count()).toBe(FINISHED);
  });

  it("claims nothing before the body is in the editor", () => {
    render(strip({ port: null }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(localStorage.getItem(KEY)).toBe("d1");
    cleanup();

    const empty = createEditor([{ type: "paragraph" }]);
    for (const rev of [null, 0]) {
      render(strip({ port: portOf(empty), rev }));
      expect(skip()).toBeNull();
      expect(localStorage.getItem(KEY)).toBe("d1");
      cleanup();
    }
  });

  it("is above the tour doc only", () => {
    mountStrip({ docId: "d2" });
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    mountStrip({ memberId: "m2" });
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    mountStrip({ workspaceId: "w2" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reads a reloaded body, which fires no update", () => {
    const { editor, element, rerender } = mountStrip();
    const reloaded = markdownToProsemirror(
      "- [x] one\n- [x] two\n- [x] three\n- [ ] four\n",
    ).content;
    editor.commands.setContent(reloaded, { emitUpdate: false });
    rerender(element({ rev: 2 }));
    expect(count()).toBe("3 of 4 tried");
  });

  it("renders again only when the count changes", () => {
    const rendered = vi.fn();
    const editor = tourEditor();
    render(
      <Profiler id="strip" onRender={rendered}>
        {strip({ port: portOf(editor) })}
      </Profiler>,
    );
    rendered.mockClear();
    act(() => {
      editor.commands.focus("end");
      typeText(editor, "more words");
    });
    expect(rendered).not.toHaveBeenCalled();
    tick(editor, [1]);
    expect(rendered).toHaveBeenCalled();
  });

  it("names what Skip skips, and keeps the word it shows", () => {
    mountStrip();
    expect(skip()).toHaveTextContent(/^Skip$/);
    expect(skip()).toHaveAccessibleName("Skip the tour");
  });

  it("is gone for good after Skip", () => {
    const { element, rerender } = mountStrip();
    fireEvent.click(skip()!);
    expect(skip()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    rerender(element({ rev: 2 }));
    expect(skip()).toBeNull();
  });

  it("is gone for good once the doc holds no box", () => {
    const { editor, unmount } = mountStrip();
    act(() => {
      editor.commands.setContent({ type: "doc", content: [{ type: "paragraph" }] });
    });
    expect(skip()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    unmount();
    mountStrip();
    expect(skip()).toBeNull();
  });

  it("follows a dismissal made in another window", () => {
    mountStrip();
    act(() => {
      localStorage.removeItem(KEY);
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    });
    expect(skip()).toBeNull();
  });

  it("still hides when storage refuses to forget", () => {
    mountStrip();
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    fireEvent.click(skip()!);
    expect(skip()).toBeNull();
  });
});

describe("the four of four card", () => {
  const request = vi.fn();
  function NewDoc() {
    useCommandHandler("new-doc", request);
    return null;
  }
  function mountBoth() {
    const editor = tourEditor();
    const port = portOf(editor);
    const props = { workspaceId: "w1", memberId: "m1", docId: "d1", port, rev: 1 };
    render(
      <CommandRegistryProvider>
        <NewDoc />
        <DocsTourStrip {...props} />
        <DocsTourDone {...props} />
      </CommandRegistryProvider>,
    );
    return editor;
  }
  beforeEach(() => {
    localStorage.setItem(KEY, "d1");
    request.mockClear();
  });

  it("appears at four and not before", () => {
    const editor = mountBoth();
    tick(editor, [0, 1, 2]);
    expect(screen.queryByText("That is all of Docs.")).toBeNull();
    tick(editor, [3]);
    expect(screen.getByText("That is all of Docs.")).toBeTruthy();
    expect(
      screen.getByText("Write privately, link the work, publish when it is ready."),
    ).toBeTruthy();
  });

  it("keeps the doc and drops the tour", () => {
    const editor = mountBoth();
    tick(editor, [0, 1, 2, 3]);
    fireEvent.click(screen.getByRole("button", { name: "Keep this doc" }));
    expect(screen.queryByText("That is all of Docs.")).toBeNull();
    expect(skip()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("starts another doc through the new doc command", async () => {
    const editor = mountBoth();
    tick(editor, [0, 1, 2, 3]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Write your own" }));
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("is not there once the tour was dismissed", () => {
    act(() => dismissDocsTour("w1", "m1"));
    const editor = mountBoth();
    tick(editor, [0, 1, 2, 3]);
    expect(screen.queryByText("That is all of Docs.")).toBeNull();
  });
});

describe("what a screen reader hears at four", () => {
  beforeEach(() => localStorage.setItem(KEY, "d1"));

  it("says the card once the fourth box is ticked, without its buttons", () => {
    const { editor } = mountStrip();
    tick(editor, [0, 1, 2]);
    expect(count()).toBe("3 of 4 tried");
    tick(editor, [3]);
    expect(count()).toBe(FINISHED);
    tick(editor, [3], false);
    expect(count()).toBe("3 of 4 tried");
  });

  it("says nothing about the card on a doc opened at four", () => {
    const editor = tourEditor();
    tick(editor, [0, 1, 2, 3]);
    mountStrip({ editor });
    expect(count()).toBe("4 of 4 tried");
  });
});

/** The doc column around the tour's controls: its title, then its text. */
function mountColumn({ editable = true } = {}) {
  localStorage.setItem(KEY, "d1");
  const editor = tourEditor();
  const port = portOf(editor);
  const props = { workspaceId: "w1", memberId: "m1", docId: "d1", port, rev: 1 };
  render(
    <div>
      <DocsTourStrip {...props} />
      <textarea aria-label="Doc title" />
      <div role="textbox" aria-label="Doc body" contentEditable={editable} tabIndex={0} />
      <DocsTourDone {...props} />
      <button type="button">Elsewhere</button>
    </div>,
  );
  tick(editor, [0, 1, 2, 3]);
}
const named = (name: string) => screen.getByRole("button", { name });
const title = () => screen.getByRole("textbox", { name: "Doc title" });
const body = () => screen.getByRole("textbox", { name: "Doc body" });

describe("the focus after a control removes itself", () => {
  describe.each(["Skip the tour", "Keep this doc"])("%s", (name) => {
    it("goes to the doc's text", () => {
      mountColumn();
      named(name).focus();
      fireEvent.click(named(name));
      expect(document.activeElement).toBe(body());
    });

    it("goes to the title when the text cannot take it", () => {
      mountColumn({ editable: false });
      named(name).focus();
      fireEvent.click(named(name));
      expect(document.activeElement).toBe(title());
    });

    it("stays where it is when the control did not have it", () => {
      mountColumn();
      named("Elsewhere").focus();
      fireEvent.click(named(name));
      expect(document.activeElement).toBe(named("Elsewhere"));
      expect(skip()).toBeNull();
    });
  });
});

const empty: DocsLandingExplorer = {
  state: "ready",
  complete: true,
  memberId: "m1",
  sections: [],
  docs: [],
  folders: [],
  teams: [],
};

const host = (overrides: Partial<DocsTourHost> = {}): DocsTourHost => ({
  workspaceId: "w1",
  memberId: "m1",
  create: vi.fn(async () => undefined),
  sync: vi.fn(async () => undefined),
  open: vi.fn(),
  message: (error) => (error as Error).message,
  ...overrides,
});

function Zero({
  tourHost,
  offline = false,
  explorer = empty,
}: {
  tourHost: DocsTourHost;
  offline?: boolean;
  explorer?: DocsLandingExplorer;
}) {
  const tour = useDocsTourStart(tourHost);
  return (
    <DocsLanding
      explorer={explorer}
      offline={offline}
      onNewDoc={vi.fn()}
      onImport={vi.fn()}
      onSearch={vi.fn()}
      onOpen={vi.fn()}
      {...(tour === undefined ? {} : { tour })}
    />
  );
}

const hero = () => screen.getByRole("button", { name: /Start with a doc that shows you around/ });
const press = async (times = 1) => {
  await act(async () => {
    for (let index = 0; index < times; index += 1) fireEvent.click(hero());
  });
};
type Create = Parameters<DocsTourHost["create"]>[0];
const sent = (create: ReturnType<typeof vi.fn>) =>
  create.mock.calls.map(([input]) => input as Create);

describe("the hero of the zero state", () => {
  it("offers the tour first, with what it is", () => {
    render(<Zero tourHost={host()} />);
    expect(hero()).toHaveTextContent(
      "A real doc you can edit. Four things to try, about two minutes.",
    );
    expect(hero()).toHaveTextContent("Open it");
    expect(screen.getByText("Or start from")).toBeTruthy();
  });

  it("creates a private Welcome to Docs from the tour body and opens it after a pull", async () => {
    const order: string[] = [];
    const create = vi.fn(async (_input: Create) => void order.push("create"));
    const tourHost = host({
      create,
      sync: vi.fn(async () => void order.push("sync")),
      open: vi.fn(() => void order.push("open")),
    });
    render(<Zero tourHost={tourHost} />);
    await press();
    const [input] = sent(create);
    expect(input).toMatchObject({ scopeKey: "user:m1", title: "Welcome to Docs" });
    expect(input!.content).toEqual(markdownToProsemirror(DOCS_TOUR_MARKDOWN).content);
    expect(new Set(Object.values(input!.ids)).size).toBe(3);
    expect(tourHost.open).toHaveBeenCalledWith(input!.ids.docId);
    expect(order).toEqual(["create", "sync", "open"]);
    expect(localStorage.getItem(KEY)).toBe(input!.ids.docId);
  });

  it("makes one doc from a double press", async () => {
    let answer: () => void = () => undefined;
    const create = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    render(<Zero tourHost={host({ create })} />);
    await press(2);
    expect(create).toHaveBeenCalledTimes(1);
    expect(hero()).toBeDisabled();
    expect(hero()).toHaveTextContent("Opening…");
    await act(async () => answer());
    expect(hero()).toBeEnabled();
  });

  it("stays pressed when the view is left and opened again", async () => {
    const create = vi.fn(() => new Promise<void>(() => undefined));
    const tourHost = host({ create });
    const view = render(<Zero tourHost={tourHost} />);
    await press();
    view.unmount();
    render(<Zero tourHost={tourHost} />);
    expect(hero()).toBeDisabled();
    await press();
    expect(create).toHaveBeenCalledTimes(1);
  });

  /** A create that answers when the test says so. */
  function held() {
    let answer: () => void = () => undefined;
    const create = vi.fn(
      (_input: Create) => new Promise<void>((resolve) => (answer = () => resolve())),
    );
    return { create, answer: () => act(async () => answer()) };
  }

  it("does not open a doc for a member who left, and still makes it", async () => {
    const { create, answer } = held();
    const tourHost = host({ create });
    const view = render(<Zero tourHost={tourHost} />);
    await press();
    view.unmount();
    await answer();
    expect(tourHost.sync).toHaveBeenCalledTimes(1);
    expect(tourHost.open).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBe(sent(create)[0]!.ids.docId);
  });

  it.each<[string, Partial<DocsTourHost>]>([
    ["workspace", { workspaceId: "w2" }],
    ["member", { memberId: "m2" }],
  ])("does not open it in another %s", async (_name, other) => {
    const { create, answer } = held();
    const open = vi.fn();
    const view = render(<Zero tourHost={host({ create, open })} />);
    await press();
    view.rerender(<Zero tourHost={host({ create, open, ...other })} />);
    view.rerender(<Zero tourHost={host({ create, open })} />);
    await answer();
    expect(open).not.toHaveBeenCalled();
  });

  it("ends idle on a landing mounted while the create runs, which opens nothing", async () => {
    const { create, answer } = held();
    const tourHost = host({ create });
    const view = render(<Zero tourHost={tourHost} />);
    await press();
    view.unmount();
    render(<Zero tourHost={tourHost} />);
    expect(hero()).toHaveTextContent("Opening…");
    await answer();
    expect(hero()).toBeEnabled();
    expect(hero()).toHaveTextContent("Open it");
    expect(tourHost.open).not.toHaveBeenCalled();
  });

  it("replays the same write for a member who left and presses again", async () => {
    const { create, answer } = held();
    const tourHost = host({ create });
    const view = render(<Zero tourHost={tourHost} />);
    await press();
    view.unmount();
    await answer();
    render(<Zero tourHost={tourHost} />);
    await press();
    await answer();
    const [first, second] = sent(create);
    expect(second!.ids).toEqual(first!.ids);
    expect(tourHost.open).toHaveBeenCalledWith(first!.ids.docId);
  });

  it("is not left busy when opening throws, and the next press replays", async () => {
    const create = vi.fn(async (_input: Create) => undefined);
    const open = vi.fn().mockImplementationOnce(() => {
      throw new Error("No route.");
    });
    render(<Zero tourHost={host({ create, open })} />);
    await press();
    expect(hero()).toBeEnabled();
    expect(hero()).toHaveTextContent("Open it");
    expect(screen.getByRole("alert")).toHaveTextContent("No route.");
    await press();
    const [first, second] = sent(create);
    expect(second!.ids).toEqual(first!.ids);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("says why it failed, and a retry replays the same write", async () => {
    const create = vi
      .fn(async (_input: Create) => undefined)
      .mockRejectedValueOnce(new Error("The connection dropped."));
    const tourHost = host({ create });
    render(<Zero tourHost={tourHost} />);
    await press();
    expect(screen.getByRole("alert")).toHaveTextContent("The connection dropped.");
    expect(tourHost.open).not.toHaveBeenCalled();
    await press();
    expect(screen.queryByRole("alert")).toBeNull();
    const [first, second] = sent(create);
    expect(second!.ids).toEqual(first!.ids);
    expect(tourHost.open).toHaveBeenCalledTimes(1);
  });

  it("makes new ids once a create was answered", async () => {
    const create = vi.fn(async (_input: Create) => undefined);
    render(<Zero tourHost={host({ create })} />);
    await press();
    await press();
    const [first, second] = sent(create);
    expect(second!.ids.docId).not.toBe(first!.ids.docId);
  });

  it("opens the doc even when the pull fails", async () => {
    const tourHost = host({ sync: vi.fn(async () => Promise.reject(new Error("offline"))) });
    render(<Zero tourHost={tourHost} />);
    await press();
    expect(tourHost.open).toHaveBeenCalledTimes(1);
  });

  it("does nothing offline and says why", async () => {
    const tourHost = host();
    render(<Zero tourHost={tourHost} offline />);
    expect(hero()).toBeDisabled();
    expect(hero()).toHaveAccessibleDescription(
      "You are offline. Creating and importing docs needs a connection.",
    );
    await press();
    expect(tourHost.create).not.toHaveBeenCalled();
  });

  it("is not offered while the docs are not on this device", () => {
    render(<Zero tourHost={host()} offline explorer={{ ...empty, complete: false }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Your docs are not on this device yet.");
    expect(screen.queryByText("Start with a doc that shows you around")).toBeNull();
  });

  it("is absent while the host cannot start one", () => {
    render(<Zero tourHost={host({ memberId: undefined })} />);
    expect(screen.queryByText("Start with a doc that shows you around")).toBeNull();
    expect(screen.getByText("Start from")).toBeTruthy();
  });
});

describe("a tour whose doc is gone", () => {
  type Input = Parameters<typeof useForgetGoneDocsTour>[0];
  function Forget(input: Input) {
    useForgetGoneDocsTour(input);
    return null;
  }
  const answered = { state: "ready", complete: true, memberId: "m1", docs: [] } as const;
  const gone: Input = { workspaceId: "w1", explorer: answered, docId: "d1", gone: true };
  beforeEach(() => localStorage.setItem(KEY, "d1"));

  it("is forgotten once a complete replica and the server agree", () => {
    render(<Forget {...gone} />);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each<[string, Partial<Input>]>([
    ["the replica is still loading", { explorer: { state: "syncing" } }],
    ["a scope has not answered", { explorer: { ...answered, complete: false } }],
    ["the replica still lists it", { explorer: { ...answered, docs: [{ id: "d1" }] } }],
    ["the server has not answered", { gone: false }],
    ["another doc is the one missing", { docId: "d2" }],
    ["no doc is open", { docId: undefined }],
  ])("is not forgotten while %s", (_name, override) => {
    render(<Forget {...gone} {...override} />);
    expect(localStorage.getItem(KEY)).toBe("d1");
  });
});
