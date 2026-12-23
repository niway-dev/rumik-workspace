/**
 * The Docs page as a host mounts it: `DescriptionEditorView` with the real `useDocsEditorMenus`,
 * the real `useDocumentLinks`, the member directory the wrapper builds and a block move planner.
 * Only the server write is stubbed. These tests drive the editor the way a person does (typing,
 * clicks, keys) and read the stored body from the editor's port.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mentionHref, UNAVAILABLE_MENTION_NAME } from "@rumik/markdown/mentions";
import { TextSelection } from "@tiptap/pm/state";
import { useMemo, useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorPort,
  type DescriptionEditorViewProps,
} from "../description-editor-view";
import { createTestPlanner, type TestPlanner } from "./block-controls-test-kit";
import type { TagDocRow } from "./doc-tags";
import type { DocumentLinkInput } from "./editor-document-links";
import { createMentionDirectory } from "./editor-member-mentions";
import {
  memberDirectoryOf,
  useDocsEditorMenus,
  type ReplicaMemberRow,
  type TagFilter,
} from "./use-docs-editor-menus";
import { useDocumentLinks } from "./use-document-links";

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  cleanup();
  // ProseMirror's focus handler schedules a 20 ms selection sync: let it fire first.
  await new Promise((resolve) => setTimeout(resolve, 40));
});

const member = (id: string, displayName: string, status = "active"): ReplicaMemberRow => ({
  id,
  data: { displayName, status, role: "member" },
});
const ANA = member("m_ana", "Ana Ruiz");
const BEA = member("m_bea", "Beatriz Ñandú");

const DOCS: DocumentLinkInput["docs"] = [
  { id: "src", number: 1, scopeKey: "team:core", title: "Source" },
  { id: "a", number: 2, scopeKey: "team:core", title: "Runbook" },
  { id: "e", number: 5, scopeKey: "team:core", title: "Ana onboarding" },
];

const docInput = (docs: DocumentLinkInput["docs"]): DocumentLinkInput => ({
  source: { docId: "src", scopeKey: "team:core" },
  docs,
  grants: [],
  folders: [],
  teamIds: ["core"],
  teamNames: { core: "Core" },
  scopeLabel: () => "Core",
});

const text = (value: string, marks?: unknown[]) => ({
  type: "text",
  text: value,
  ...(marks === undefined ? {} : { marks }),
});
const paragraph = (...content: unknown[]) =>
  content.length === 0 ? { type: "paragraph" } : { type: "paragraph", content };
const body = (...content: unknown[]) => ({ type: "doc", content });
const mention = (id: string) =>
  text("@member", [{ type: "link", attrs: { href: mentionHref(id) } }]);
const wikiLink = (key: string) => ({
  type: "wikiLink",
  attrs: { key, kind: null, label: null },
});

type World = {
  members: ReplicaMemberRow[] | undefined;
  docs: DocumentLinkInput["docs"];
  tagDocs: TagDocRow[];
  readOnly: boolean;
  /** `undefined`: the host gave no planner. */
  planner: TestPlanner | undefined;
  presentation: "page" | "field";
  withLinks: boolean;
};

type SetupOptions = Partial<World> & { content?: unknown };

function setup(options: SetupOptions = {}) {
  const world: World = {
    members: [ANA, BEA],
    docs: DOCS,
    tagDocs: [{ id: "d2", tags: ["launch"] }],
    readOnly: false,
    planner: createTestPlanner(),
    presentation: "page",
    withLinks: true,
    ...options,
  };
  const onTagFilter = vi.fn<(filter: TagFilter) => void>();
  const onSave = vi.fn<DescriptionEditorViewProps["onSave"]>(async () => ({
    status: "saved",
    rev: 2,
  }));
  const onNotify = vi.fn();
  const onDirtyChange = vi.fn();
  const openDoc = vi.fn();
  const port: { current: DescriptionEditorPort | null } = { current: null };
  const renders = { count: 0 };
  let setTick: (value: number) => void = () => {};

  function Harness() {
    const [, setCount] = useState(0);
    setTick = setCount;
    renders.count += 1;
    const menus = useDocsEditorMenus({
      docId: "src",
      members: world.members,
      docs: world.tagDocs,
      onTagFilter,
    });
    // What `DocsPageEditor` builds from the replica rows.
    const mentionDirectory = useMemo(
      () => createMentionDirectory(memberDirectoryOf(world.members ?? [])),
      // The members array is replaced by the test on every change.
      // oxlint-disable-next-line react-hooks/exhaustive-deps
      [world.members],
    );
    const links = useDocumentLinks({
      input: docInput(world.docs),
      ready: true,
      canWrite: !world.readOnly,
      sourceScopeWritable: true,
      draftScopeKey: "user:me",
      newId: () => "id1",
      createLinkedDoc: async () => {
        throw new Error("not used");
      },
      createdForIntent: () => undefined,
      openDoc,
      notify: vi.fn(),
      errorMessage: () => "failed",
    });
    const page = world.presentation === "page";
    return (
      <>
        <DescriptionEditorView
          heading={null}
          presentation={world.presentation}
          ariaLabel="Doc body"
          noun="doc"
          body={{ rev: 1, content: options.content ?? body(paragraph()) }}
          readOnly={world.readOnly}
          onSave={onSave}
          onReload={async () => undefined}
          onNotify={onNotify}
          onDirtyChange={onDirtyChange}
          onCollabPort={(next) => {
            port.current = next;
          }}
          {...(page
            ? {
                editorMenus: menus.editorMenus,
                onTagClick: menus.onTagClick,
                mentionDirectory,
                ...(world.planner === undefined ? {} : { blockMovePlanner: world.planner }),
                ...(world.withLinks ? links.viewProps : {}),
              }
            : {})}
        />
        {menus.dialog}
      </>
    );
  }
  const view = render(<Harness />);
  const user = userEvent.setup();
  return {
    user,
    world,
    view,
    onSave,
    onNotify,
    onDirtyChange,
    onTagFilter,
    openDoc,
    port,
    renders,
    /** Changes what the host holds and re-renders, as a replica update does. */
    update(next: Partial<World>) {
      Object.assign(world, next);
      act(() => setTick(Math.random()));
    },
    json: () => port.current!.getState().doc.toJSON() as { content: Array<Record<string, any>> },
    dispatch(build: (tr: ReturnType<DescriptionEditorPort["getState"]>["tr"]) => unknown) {
      const tr = port.current!.getState().tr;
      build(tr);
      act(() => port.current!.dispatch(tr));
    },
  };
}

async function editor() {
  const node = await screen.findByRole("textbox", { name: "Doc body" });
  await waitFor(() => expect(node.getAttribute("contenteditable")).not.toBeNull());
  return node;
}

/** Puts the caret at the end of the document, as Ctrl+End does in a browser. */
function caretAtEnd(dispatch: ReturnType<typeof setup>["dispatch"]) {
  dispatch((tr) => tr.setSelection(TextSelection.atEnd(tr.doc)));
}

async function writable(world: { readOnly: boolean }) {
  const root = await editor();
  await waitFor(() =>
    expect(root).toHaveAttribute("contenteditable", world.readOnly ? "false" : "true"),
  );
  return root;
}

const painted = () =>
  [...document.querySelectorAll<HTMLElement>("[data-rumik-mention]")].map((el) => el.textContent);

const blockTexts = (json: { content: Array<Record<string, any>> }) =>
  json.content.map((block) =>
    (block.content ?? []).map((node: { text?: string }) => node.text ?? "").join(""),
  );

// ── `@`: People and Documents ────────────────────────────────────────────────────────────────

describe("@ with People and Documents together", () => {
  it("lists both in one menu, and stores a person and a doc in the same body", async () => {
    const { user, json } = setup();
    const root = await writable({ readOnly: false });
    await user.click(root);
    await user.keyboard("@Ana");

    // One menu, one source per group, nothing listed twice.
    expect(await screen.findAllByRole("listbox")).toHaveLength(1);
    const person = await screen.findByRole("option", { name: /Ana Ruiz/ });
    const doc = await screen.findByRole("option", { name: /Ana onboarding/ });
    expect(screen.getAllByRole("option", { name: /Ana Ruiz/ })).toHaveLength(1);
    expect(screen.getAllByRole("option", { name: /Ana onboarding/ })).toHaveLength(1);
    // Documents are listed before People.
    expect(doc.compareDocumentPosition(person) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(person);
    await user.keyboard(" and @Ana");
    await user.click(await screen.findByRole("option", { name: /Ana onboarding/ }));

    await waitFor(() => {
      const nodes = json().content[0]!.content as Array<Record<string, any>>;
      expect(nodes.some((node) => node.type === "wikiLink" && node.attrs.key === "DOC-5")).toBe(
        true,
      );
      expect(
        nodes.some((node) =>
          node.marks?.some(
            (mark: Record<string, any>) => mark.attrs?.href === mentionHref("m_ana"),
          ),
        ),
      ).toBe(true);
    });
    // The member's name is never stored in the body.
    expect(JSON.stringify(json())).not.toContain("Ana Ruiz");
    expect(painted()).toEqual(["@Ana Ruiz"]);
  });

  it("serves `@` with People alone when there is no document port", async () => {
    const { user } = setup({ withLinks: false });
    const root = await writable({ readOnly: false });
    await user.click(root);
    await user.keyboard("@Ana");
    expect(await screen.findByRole("option", { name: /Ana Ruiz/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Ana onboarding/ })).toBeNull();
  });

  it("keeps `[[` for documents and never lists people there", async () => {
    const { user } = setup();
    const root = await writable({ readOnly: false });
    await user.click(root);
    await user.keyboard("[[[[Ana");
    expect(await screen.findByRole("option", { name: /Ana onboarding/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Ana Ruiz/ })).toBeNull();
  });

  it("stops offering a member the replica no longer holds", async () => {
    const { user, update } = setup();
    const root = await writable({ readOnly: false });
    await user.click(root);
    update({ members: [BEA] });
    await user.keyboard("@Ana");
    await screen.findByRole("option", { name: /Ana onboarding/ });
    expect(screen.queryByRole("option", { name: /Ana Ruiz/ })).toBeNull();
  });
});

// ── `#`: tags ────────────────────────────────────────────────────────────────────────────────

describe("# tags", () => {
  it("suggests tags of readable docs, paints the chosen one and keeps it as plain text", async () => {
    const { user, json } = setup();
    const root = await writable({ readOnly: false });
    await user.click(root);
    await user.keyboard("#lau");
    await user.click(await screen.findByRole("option", { name: /#launch/ }));
    await waitFor(() => expect(document.querySelector('[data-doc-tag="launch"]')).not.toBeNull());
    expect(JSON.stringify(json())).toContain("#launch");
    expect(JSON.stringify(json())).not.toContain("docTag");
  });

  it("reports a click on a painted tag, keeps the caret and saves nothing", async () => {
    const { user, onTagFilter, onSave, onDirtyChange } = setup({
      content: body(paragraph(text("Ship #launch soon"))),
    });
    await writable({ readOnly: false });
    const tag = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-doc-tag="launch"]');
      expect(found).not.toBeNull();
      return found!;
    });
    await user.click(tag);
    expect(onTagFilter).toHaveBeenCalledTimes(1);
    expect(onTagFilter).toHaveBeenCalledWith({ tag: "launch", docId: "src" });
    expect(await editor()).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
  });

  it("reports the click of a read-only page too", async () => {
    const { user, onTagFilter } = setup({
      readOnly: true,
      content: body(paragraph(text("Ship #launch soon"))),
    });
    await writable({ readOnly: true });
    const tag = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-doc-tag="launch"]');
      expect(found).not.toBeNull();
      return found!;
    });
    await user.click(tag);
    expect(onTagFilter).toHaveBeenCalledWith({ tag: "launch", docId: "src" });
  });

  it("calls the host's newest handler, not the first one the editor saw", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const content = body(paragraph(text("Ship #launch soon")));
    function Switch({ handler }: { handler: (tag: string) => void }) {
      return (
        <DescriptionEditorView
          heading={null}
          presentation="page"
          ariaLabel="Doc body"
          body={{ rev: 1, content }}
          onSave={async () => ({ status: "saved", rev: 2 })}
          onReload={async () => undefined}
          onNotify={() => {}}
          onTagClick={(tag) => handler(tag)}
        />
      );
    }
    const user = userEvent.setup();
    const { rerender } = render(<Switch handler={first} />);
    await editor();
    rerender(<Switch handler={second} />);
    const tag = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-doc-tag="launch"]');
      expect(found).not.toBeNull();
      return found!;
    });
    await user.click(tag);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith("launch");
  });
});

// ── Painted mentions: rename, revocation, links ──────────────────────────────────────────────

describe("painted mentions", () => {
  const withMentions = body(
    paragraph(text("Ask "), mention("m_ana"), text(" and "), mention("m_bea"), text(" now")),
  );

  it("shows each viewer's names, follows a rename and a revocation, and never saves for it", async () => {
    const { world, update, json, onSave, onDirtyChange, port } = setup({
      content: withMentions,
    });
    await writable(world);
    await waitFor(() => expect(painted()).toEqual(["@Ana Ruiz", "@Beatriz Ñandú"]));
    const before = JSON.stringify(json());

    update({ members: [member("m_ana", "Ana Ruiz-Lopez"), BEA] });
    expect(painted()).toEqual(["@Ana Ruiz-Lopez", "@Beatriz Ñandú"]);

    // Ana is removed from this viewer's replica: a neutral label, with no id on the element.
    update({ members: [BEA] });
    expect(painted()).toEqual([`@${UNAVAILABLE_MENTION_NAME}`, "@Beatriz Ñandú"]);
    const gone = document.querySelectorAll("[data-rumik-mention]")[0]!;
    expect(gone).toHaveAttribute("data-mention-state", "unavailable");
    expect(gone).not.toHaveAttribute("data-mention-member");
    expect(gone.outerHTML).not.toContain("m_ana");

    // While the replica loads the directory is empty, not open.
    update({ members: undefined });
    expect(painted()).toEqual([`@${UNAVAILABLE_MENTION_NAME}`, `@${UNAVAILABLE_MENTION_NAME}`]);

    // The saved body is untouched: no name, no save, never dirty.
    expect(JSON.stringify(json())).toBe(before);
    expect(JSON.stringify(json())).not.toContain("Ruiz");
    expect(onSave).not.toHaveBeenCalled();
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
    expect(port.current!.isDirty()).toBe(false);
  });

  it("keeps the caret and the focus while names change", async () => {
    const { update, port, dispatch } = setup({ content: withMentions });
    const root = await writable({ readOnly: false });
    await waitFor(() => expect(painted()).toHaveLength(2));
    act(() => root.focus());
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, 5)));
    const caret = port.current!.getState().selection.from;
    expect(root).toHaveFocus();

    update({ members: [member("m_ana", "Ana R."), BEA] });
    update({ members: [BEA] });

    expect(root).toHaveFocus();
    expect(port.current!.getState().selection.from).toBe(caret);
    expect(port.current!.getState().selection.empty).toBe(true);
  });

  it("never follows a mention's reserved address, editable or read-only", async () => {
    const view = setup({ content: withMentions });
    await writable({ readOnly: false });
    await waitFor(() => expect(painted()).toHaveLength(2));
    const chip = document.querySelector<HTMLElement>("[data-rumik-mention]")!;
    expect(fireEvent.click(chip)).toBe(false);
    expect(fireEvent(chip, new MouseEvent("auxclick", { bubbles: true, cancelable: true }))).toBe(
      false,
    );

    view.update({ readOnly: true });
    await writable({ readOnly: true });
    expect(fireEvent.click(document.querySelector<HTMLElement>("[data-rumik-mention]")!)).toBe(
      false,
    );
    // The stored link is still an anchor in the DOM, so it must refuse to navigate too.
    const stored = document.querySelector<HTMLAnchorElement>(`a[href="${mentionHref("m_ana")}"]`);
    expect(stored).not.toBeNull();
    expect(fireEvent.click(stored!)).toBe(false);
  });

  it("still lets an ordinary web link navigate", async () => {
    const { world } = setup({
      content: body(
        paragraph(
          text("see "),
          text("the site", [{ type: "link", attrs: { href: "https://example.com/x" } }]),
        ),
      ),
    });
    await writable(world);
    const anchor = await waitFor(() => {
      const found = document.querySelector<HTMLAnchorElement>('a[href="https://example.com/x"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(fireEvent.click(anchor)).toBe(true);
  });

  it("removes a whole mention with one Backspace, not one invisible character at a time", async () => {
    const { user, json, dispatch } = setup({
      content: body(paragraph(text("Hi "), mention("m_ana"))),
    });
    const root = await writable({ readOnly: false });
    await waitFor(() => expect(painted()).toEqual(["@Ana Ruiz"]));
    await user.click(root);
    caretAtEnd(dispatch);
    await user.keyboard("{Backspace}");
    expect(blockTexts(json())).toEqual(["Hi "]);
  });
});

// ── Document links ───────────────────────────────────────────────────────────────────────────

describe("document links beside mentions and tags", () => {
  const mixed = body(
    paragraph(text("See "), wikiLink("DOC-2"), text(" with "), mention("m_ana"), text(" #launch")),
  );

  it("opens a keyed link by click and by Enter, and a click on a tag or a mention is not a link", async () => {
    const { user, openDoc, onTagFilter, dispatch } = setup({ content: mixed });
    const root = await writable({ readOnly: false });
    const link = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-wiki-link="DOC-2"]');
      expect(found).toHaveTextContent("Runbook");
      return found!;
    });
    await user.click(link);
    expect(openDoc).toHaveBeenCalledTimes(1);
    expect(openDoc).toHaveBeenCalledWith("a");

    // A mention and a tag next to it open nothing.
    await user.click(document.querySelector<HTMLElement>("[data-rumik-mention]")!);
    await user.click(document.querySelector<HTMLElement>('[data-doc-tag="launch"]')!);
    expect(openDoc).toHaveBeenCalledTimes(1);
    expect(onTagFilter).toHaveBeenCalledTimes(1);

    // Mod+Enter next to the link opens it by keyboard.
    act(() => root.focus());
    // Right after the link: "See " is 4 characters, the link is one node.
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, 6)));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(openDoc).toHaveBeenCalledTimes(2);
  });

  it("shows a renamed doc title at once and reads a revoked doc as unavailable", async () => {
    const { world, update, onSave, json } = setup({ content: mixed });
    await writable(world);
    const title = () => document.querySelector('[data-wiki-link="DOC-2"]')?.textContent;
    await waitFor(() => expect(title()).toBe("Runbook"));
    const before = JSON.stringify(json());

    update({ docs: DOCS.map((doc) => (doc.id === "a" ? { ...doc, title: "Runbook v2" } : doc)) });
    await waitFor(() => expect(title()).toBe("Runbook v2"));
    update({ docs: DOCS.filter((doc) => doc.id !== "a") });
    await waitFor(() => expect(title()).toBe("Unavailable doc"));

    expect(JSON.stringify(json())).toBe(before);
    expect(onSave).not.toHaveBeenCalled();
  });
});

// ── Block controls and the undo guard ────────────────────────────────────────────────────────

describe("block controls", () => {
  const three = body(paragraph(text("Alpha")), paragraph(text("Beta")), paragraph(text("Gamma")));
  const AltShiftDown = "{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}";

  async function focusFirstBlock(
    user: ReturnType<typeof userEvent.setup>,
    dispatch: ReturnType<typeof setup>["dispatch"],
  ) {
    const root = await writable({ readOnly: false });
    await user.click(root);
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, 2)));
    return root;
  }

  it("moves a block through the planner as one undoable step", async () => {
    const { user, json, dispatch } = setup({ content: three });
    await focusFirstBlock(user, dispatch);
    await user.keyboard(AltShiftDown);
    expect(blockTexts(json())).toEqual(["Beta", "Alpha", "Gamma"]);
    await user.keyboard("{Control>}z{/Control}");
    expect(blockTexts(json())).toEqual(["Alpha", "Beta", "Gamma"]);
    await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(blockTexts(json())).toEqual(["Beta", "Alpha", "Gamma"]);
  });

  it("refuses to undo a move over another writer's edit, and says so", async () => {
    const { user, json, dispatch, onNotify } = setup({ content: three });
    await focusFirstBlock(user, dispatch);
    await user.keyboard(AltShiftDown);
    expect(blockTexts(json())).toEqual(["Beta", "Alpha", "Gamma"]);

    // Another writer types into the block that crossed the moved one.
    dispatch((tr) => tr.insertText(" (theirs)", 5).setMeta("addToHistory", false));
    expect(blockTexts(json())).toEqual(["Beta (theirs)", "Alpha", "Gamma"]);

    await user.keyboard("{Control>}z{/Control}");
    expect(blockTexts(json())).toEqual(["Beta (theirs)", "Alpha", "Gamma"]);
    await waitFor(() =>
      expect(onNotify).toHaveBeenCalledWith(expect.stringContaining("would overwrite"), "info"),
    );
    // The live region says it too, for a screen reader.
    expect(screen.getByRole("status")).toHaveTextContent(/would overwrite/);
  });

  it("leaves undo of typing alone after another writer's edit", async () => {
    const { user, json, dispatch } = setup({ content: three });
    await focusFirstBlock(user, dispatch);
    await user.keyboard("X");
    dispatch((tr) => tr.insertText("!", 7 + 2).setMeta("addToHistory", false));
    await user.keyboard("{Control>}z{/Control}");
    expect(blockTexts(json())[0]).toBe("Alpha");
  });

  it("fails closed: with the planner's gate off, Move is disabled with the reason and nothing moves", async () => {
    const planner = createTestPlanner({ enabled: false, reason: "live-editing" });
    const { user, json, dispatch } = setup({ content: three, planner });
    await focusFirstBlock(user, dispatch);
    await user.keyboard(AltShiftDown);
    expect(blockTexts(json())).toEqual(["Alpha", "Beta", "Gamma"]);

    await user.keyboard("{Alt>}{Shift>}m{/Shift}{/Alt}");
    const down = await screen.findByRole("menuitem", { name: "Move down" });
    expect(down).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Duplicate" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("draws no controls without a planner, and the page still edits", async () => {
    const { user, json, view } = setup({ content: three, planner: undefined });
    const root = await writable({ readOnly: false });
    await user.click(root);
    await user.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
    expect(blockTexts(json())).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(view.container.querySelector("[data-block-controls-frame]")).toBeNull();
    await user.keyboard("z");
    expect(blockTexts(json())[0]).toBe("zAlpha");
  });

  it("keeps the editor element, its focus and its caret when the page turns read-only and back", async () => {
    const { user, update, dispatch, port, view } = setup({ content: three });
    const root = await focusFirstBlock(user, dispatch);
    const frame = view.container.querySelector("[data-block-controls-frame]");
    expect(frame).not.toBeNull();

    update({ readOnly: true });
    await writable({ readOnly: true });
    expect(await editor()).toBe(root);
    expect(view.container.querySelector("[data-block-controls-frame]")).toBe(frame);
    // Nothing to move or add in a read-only page.
    expect(view.container.querySelector("[data-block-controls]")).toBeNull();
    expect(screen.queryByRole("button", { name: /block actions/i })).toBeNull();

    update({ readOnly: false });
    await writable({ readOnly: false });
    expect(await editor()).toBe(root);
    expect(port.current).not.toBeNull();
  });
});

// ── Table edge controls ──────────────────────────────────────────────────────────────────────

describe("table edge controls", () => {
  const cell = (type: string, value: string) => ({
    type,
    content: [paragraph(text(value))],
  });
  const withTable = body({
    type: "table",
    content: [
      { type: "tableRow", content: [cell("tableHeader", "Name")] },
      { type: "tableRow", content: [cell("tableCell", "Ana")] },
    ],
  });
  const addRow = () => screen.queryByRole("button", { name: /click to add a row/i });

  it("works on the page with no planner, saves no caret move and leaves with read-only", async () => {
    const { user, json, update, dispatch } = setup({ content: withTable, planner: undefined });
    const root = await writable({ readOnly: false });
    await user.click(root);
    dispatch((tr) => tr.setSelection(TextSelection.atStart(tr.doc)));
    await user.click(addRow()!);
    expect(json().content[0]!.content).toHaveLength(3);
    expect(root).toHaveFocus();

    update({ readOnly: true });
    await writable({ readOnly: true });
    expect(addRow()).toBeNull();
    expect(await editor()).toBe(root);
  });
});

// ── Focus and paste ──────────────────────────────────────────────────────────────────────────

describe("focus and paste", () => {
  it("pastes plain text at the caret and paints a pasted tag", async () => {
    const { user, json, dispatch } = setup({ content: body(paragraph(text("Start "))) });
    const root = await writable({ readOnly: false });
    await user.click(root);
    caretAtEnd(dispatch);
    await user.paste("pasted #launch");
    await waitFor(() => expect(blockTexts(json())).toEqual(["Start pasted #launch"]));
    expect(document.querySelector('[data-doc-tag="launch"]')).not.toBeNull();
    expect(root).toHaveFocus();
  });

  it("keeps `/` Paste as Markdown working next to the block controls", async () => {
    const { user, json } = setup({ content: body(paragraph()) });
    const root = await writable({ readOnly: false });
    await user.click(root);
    await user.keyboard("/paste");
    await user.click(await screen.findByRole("option", { name: /Paste as Markdown/ }));
    await screen.findByRole("textbox", { name: "Markdown to paste" });
    await user.paste("## Title\n\nBody");
    await waitFor(() => expect(json().content.map((block) => block.type)).toContain("heading"));
  });

  it("does not steal focus from the page while the directory loads", async () => {
    const { update } = setup({ members: undefined, content: body(paragraph(text("x"))) });
    const root = await writable({ readOnly: false });
    act(() => root.focus());
    update({ members: [ANA] });
    update({ members: [ANA, BEA] });
    expect(root).toHaveFocus();
  });
});

// ── The issue description is untouched ───────────────────────────────────────────────────────

describe("the issue description (field presentation)", () => {
  const content = body(
    paragraph(text("Ask "), mention("m_ana"), text(" about #launch")),
    paragraph(text("next")),
  );

  it("paints no tag or name, draws no block controls and opens no menus", async () => {
    const { user, view, onTagFilter, dispatch } = setup({ presentation: "field", content });
    const root = await writable({ readOnly: false });
    expect(document.querySelector("[data-doc-tag]")).toBeNull();
    expect(document.querySelector("[data-rumik-mention]")).toBeNull();
    expect(view.container.querySelector("[data-block-controls-frame]")).toBeNull();
    expect(root.closest("[data-presentation]")).toHaveAttribute("data-presentation", "field");

    await user.click(root);
    caretAtEnd(dispatch);
    await user.keyboard("@Ana#lau");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onTagFilter).not.toHaveBeenCalled();
  });
});
