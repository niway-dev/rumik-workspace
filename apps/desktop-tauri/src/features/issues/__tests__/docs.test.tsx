import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import type { Editor } from "@tiptap/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorMessage } from "@rumik/convex-api/convex/lib/errors";
import { DOCS_TOUR_MARKDOWN } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { markdownToProsemirror } from "@rumik/markdown";
import { resetDocsTour } from "@rumik/web-ui";
import {
  ROWS,
  chooseNew,
  panelOf,
  railButton,
  renderShell,
  row,
  seedStore,
  WORKSPACE_ID,
} from "./harness";

// The native drop of the Rust core: the test holds the handler and plays the OS drop itself.
const nativeDrop = vi.hoisted(() => ({
  handler: undefined as ((event: unknown) => void) | undefined,
}));
vi.mock("@/features/docs/native-markdown-drop", () => ({
  subscribeMarkdownDrop: (handler: (event: unknown) => void) => {
    nativeDrop.handler = handler;
    return () => {
      nativeDrop.handler = undefined;
    };
  },
}));
vi.mock("@/features/settings/settings-page", () => ({
  SettingsPage: () => <p>device settings</p>,
}));

// The minute clock (`useMinuteNow`, tested with its package), moved ahead by a test.
const clock = vi.hoisted(() => ({ ahead: 0 }));
vi.mock("@rumik/sync-react", async (importOriginal) => {
  const original = await importOriginal<typeof import("@rumik/sync-react")>();
  return { ...original, useMinuteNow: () => original.useMinuteNow() + clock.ahead };
});

// `menus.onTagFilter` is the filter callback the screen gave the menus; `editor.props` is what it
// handed the Docs editor on its last render (the real editor still renders).
const menus = vi.hoisted(() => ({
  onTagFilter: null as null | ((filter: { tag: string; docId: string }) => void),
}));
const editor = vi.hoisted(() => ({
  props: null as null | import("@rumik/web-ui").DocsPageEditorProps,
}));
vi.mock("@rumik/web-ui", async (importOriginal) => {
  const original = await importOriginal<typeof import("@rumik/web-ui")>();
  const React = await import("react");
  return {
    ...original,
    DocsPageEditor: React.forwardRef<
      import("@rumik/web-ui").DescriptionEditorHandle,
      import("@rumik/web-ui").DocsPageEditorProps
    >(function SpiedDocsPageEditor(props, ref) {
      editor.props = props;
      return React.createElement(original.DocsPageEditor, { ...props, ref });
    }),
    useDocsEditorMenus: (options: Parameters<typeof original.useDocsEditorMenus>[0]) => {
      menus.onTagFilter = options.onTagFilter;
      return original.useDocsEditorMenus(options);
    },
  };
});

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  localStorage.clear();
  cache.clear();
  editor.props = null;
});
afterEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";
const SCOPES = ["ws", "team:t1", "team:t2", USER_SCOPE];

const doc = (id: string, number: number, scopeKey: string, title: string, extra = {}) =>
  row("docs", id, scopeKey, {
    number,
    title,
    status: "published",
    ownerMemberId: "m1",
    tags: [],
    ...extra,
  });

const seedDocs = () =>
  seedStore({
    scopes: SCOPES,
    rows: [
      ...ROWS,
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
      row("docFolders", "f1", "ws", { name: "Handbook", sortKey: "a" }),
      doc("d1", 1, "ws", "Onboarding", { folderId: "f1" }),
      doc("d2", 2, "team:t1", "Engineering runbook", { status: "in_review" }),
      doc("d3", 3, USER_SCOPE, "Private notes", { status: "draft" }),
    ],
  });

const seedDocsWithLinks = () =>
  seedStore({
    scopes: SCOPES,
    rows: [
      ...ROWS.map((entry) => {
        if (entry.id === "i1") return { ...entry, data: { ...entry.data, specDocId: "d2" } };
        if (entry.id === "i2") return { ...entry, data: { ...entry.data, docIds: ["d2"] } };
        if (entry.id === "i3") return { ...entry, data: { ...entry.data, docIds: ["d2"] } };
        return entry;
      }),
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
      row("docFolders", "f1", "ws", { name: "Handbook", sortKey: "a" }),
      doc("d1", 1, "ws", "Onboarding", { folderId: "f1" }),
      doc("d2", 2, "team:t1", "Engineering runbook", { status: "in_review" }),
      doc("d3", 3, USER_SCOPE, "Private notes", { status: "draft" }),
    ],
  });

const seedDocsWithSpecAfterAttachment = () =>
  seedStore({
    scopes: SCOPES,
    rows: [
      ...ROWS.map((entry) => {
        if (entry.id === "i1") return { ...entry, data: { ...entry.data, docIds: ["d2"] } };
        if (entry.id === "i2") return { ...entry, data: { ...entry.data, specDocId: "d2" } };
        return entry;
      }),
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
      row("docFolders", "f1", "ws", { name: "Handbook", sortKey: "a" }),
      doc("d1", 1, "ws", "Onboarding", { folderId: "f1" }),
      doc("d2", 2, "team:t1", "Engineering runbook", { status: "in_review" }),
      doc("d3", 3, USER_SCOPE, "Private notes", { status: "draft" }),
    ],
  });

const GET_DOC = getFunctionName(api.docs.getDoc);
const GET_BODY = getFunctionName(api.bodies.getBody);

const answer = (ref: unknown, args: unknown) => {
  const name = getFunctionName(ref as never);
  const { docId, rootId } = args as { docId?: string; rootId?: string };
  if (name === GET_DOC && docId === "d2") {
    return {
      id: "d2",
      key: "DOC-2",
      title: "Engineering runbook",
      status: "in_review",
      scopeKey: "team:t1",
      ownerMemberId: "m1",
      tags: [],
      access: "write",
      rev: 1,
    };
  }
  if (name === GET_DOC && docId === "d1") {
    return {
      id: "d1",
      key: "DOC-1",
      title: "Onboarding",
      status: "published",
      scopeKey: "ws",
      ownerMemberId: "m1",
      tags: [],
      access: "write",
      rev: 1,
    };
  }
  if (name === GET_BODY) {
    return {
      rev: rootId === "d2" ? 1 : 3,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Welcome" }] }],
      },
    };
  }
  return undefined;
};

// Convex hands out one cached result per query: a fresh object on every read would loop a store.
const cache = new Map<string, unknown>();
const live = (ref: unknown, args: unknown) => {
  const key = `${getFunctionName(ref as never)}|${JSON.stringify(args)}`;
  if (!cache.has(key)) cache.set(key, answer(ref, args));
  return cache.get(key);
};

/** The explorer's own rows and buttons: the landing view repeats some of their names. */
const explorer = async () => within(await panelOf("docs"));

/** The explorer's own `New` menu (the rail has another `New`), then the entry named. */
const chooseExplorerNew = async (user: ReturnType<typeof userEvent.setup>, entry: string) => {
  await (await explorer()).findByRole("region", { name: "Workspace" });
  await user.click((await explorer()).getByRole("button", { name: "New" }));
  await user.click(await screen.findByRole("menuitem", { name: entry }));
};

describe("Docs on the desktop (AC9, AC10)", () => {
  it("has no axe violations", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));
    await screen.findByRole("region", { name: "Workspace" });
    await expectNoAxeViolations(document.body);
  });

  it("opens the Docs Explorer from the sidebar over the replica", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });

    await user.click(await railButton("docs"));

    expect(await screen.findByRole("region", { name: "Workspace" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Private · only you" })).toBeInTheDocument();
    expect((await explorer()).getByRole("button", { name: "Search docs" })).toBeInTheDocument();
    // The explorer owns the one "Docs" header; the panel draws none above it.
    expect((await explorer()).getAllByRole("heading", { name: "Docs" })).toHaveLength(1);
    // One doc waits in review.
    expect(screen.getByRole("button", { name: "Inbox, 1 unread" })).toBeInTheDocument();
  });

  const restoredDocsTab = { location: { kind: "docs", docId: null, tab: "editor" } } as const;

  it.each([
    ["the workspace is still loading", { cursors: [] }],
    ["there is no workspace", { rows: ROWS.filter((entry) => entry.table !== "workspaces") }],
  ])("titles the Docs panel itself while %s", async (_case, seed) => {
    await renderShell({ store: await seedStore(seed), live, landing: restoredDocsTab });

    const panel = await panelOf("docs");
    expect(await within(panel).findByRole("heading", { name: "Docs" })).toBeInTheDocument();
    expect(within(panel).getAllByRole("heading", { name: "Docs" })).toHaveLength(1);
    expect(within(panel).queryByRole("navigation", { name: "Docs explorer" })).toBeNull();
  });

  it("swaps the Issues panel for the one Docs Explorer when the Docs area opens", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    // The team rows live in the Issues panel; the Docs area has the explorer instead.
    expect(await panelOf("issues")).toBeInTheDocument();

    await user.click(await railButton("docs"));

    const panel = await panelOf("docs");
    expect(await within(panel).findByRole("navigation", { name: "Docs explorer" })).toBeVisible();
    expect(document.querySelector('aside[data-area="issues"]')).toBeNull();
    expect(await railButton("docs")).toHaveAttribute("aria-current", "page");
  });

  it("scopes the explorer to one team when the tab's location names it", async () => {
    const shell = await renderShell({ store: await seedDocs(), live });
    await screen.findByRole("heading", { name: "Engineering" });

    // The panel has no per-team Docs row any more; the scoped location is still a place a tab can
    // hold (a restored session, a link), and the explorer follows it.
    act(() =>
      shell.tabs().dispatch({
        type: "go",
        id: "docs-eng",
        location: { kind: "docs", docId: null, tab: "editor", teamId: "t1" },
      }),
    );

    expect(await screen.findByRole("region", { name: "Engineering" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Operations" })).not.toBeInTheDocument();
    expect((await explorer()).queryByRole("button", { name: "Show Operations" })).toBeNull();
    expect(
      within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("ENG"),
    ).toBeInTheDocument();
  });

  it("opens a doc in the editor with its live body", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));

    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );

    expect(await screen.findByRole("textbox", { name: "Doc title" })).toHaveValue("Onboarding");
    expect(await screen.findByRole("textbox", { name: "Doc body" })).toHaveTextContent("Welcome");
  });

  it("opens a doc from its row menu in a new tab", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));

    fireEvent.contextMenu(await (await explorer()).findByRole("button", { name: /^DOC-2/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));

    await waitFor(() => expect(shell.tabs().state!.tabs).toHaveLength(2));
    expect(shell.tabs().active?.location).toEqual({ kind: "docs", docId: "d2", tab: "editor" });
  });

  it("renames a doc in place from its row menu with a live write", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({}));
    await renderShell({ store: await seedDocs(), live, mutation });
    await user.click(await railButton("docs"));

    await user.click(
      await (await explorer()).findByRole("button", { name: "Actions for Engineering runbook" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "New name for Engineering runbook" });
    await user.clear(field);
    await user.type(field, "Runbook{Enter}");

    const renames = () =>
      mutation.mock.calls.filter(([ref]) => getFunctionName(ref as never) === "docs:updateDoc");
    await waitFor(() => expect(renames()).toHaveLength(1));
    expect(renames()[0]![1]).toMatchObject({ docId: "d2", patch: { title: "Runbook" } });
  });

  it("shows the oversized alert when the server reports otSession.oversized", async () => {
    const oversizedDoc = {
      id: "d1",
      key: "DOC-1",
      title: "Onboarding",
      status: "published",
      scopeKey: "ws",
      ownerMemberId: "m1",
      tags: [],
      access: "write",
      rev: 1,
      otSession: { epoch: 2, baseBodyRev: 3, activeUntil: Date.now() + 60_000, oversized: true },
    };
    const liveOversized = (ref: unknown, args: unknown) => {
      if (getFunctionName(ref as never) === GET_DOC) return oversizedDoc;
      return live(ref, args);
    };
    await renderShell({
      store: await seedDocs(),
      live: liveOversized,
      landing: { location: { kind: "docs", docId: "d1", tab: "editor" } },
    });

    expect(await screen.findByRole("textbox", { name: "Doc body" })).toHaveTextContent("Welcome");
    expect(editor.props?.serverOversized).toBe(true);
    expect(
      screen.getByText(
        "This document is over its size limit. Recent changes are visible here but not saved yet. Make it smaller to save them.",
      ),
    ).toBeInTheDocument();
  });

  it("leaves Ctrl+K to the editor's link dialog while text is selected", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));
    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );
    const body = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(body).toHaveTextContent("Welcome"));

    // The editor's own instance, as TipTap hangs it on its element: jsdom has no real selection.
    const { editor } = body as unknown as { editor: Editor };
    // `editor.commands.focus` waits a frame, so the element is focused directly.
    act(() => {
      body.focus();
      editor.commands.setTextSelection({ from: 1, to: 8 });
    });
    expect(body).toHaveFocus();
    await user.keyboard("{Control>}k{/Control}");

    expect(await screen.findByRole("dialog", { name: /link/i })).toBeInTheDocument();
    expect(document.querySelector("[data-command-menu]")).toBeNull();
  });

  it("opens the command menu on Ctrl+K from a caret in plain text", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));
    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );
    const body = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(body).toHaveTextContent("Welcome"));

    act(() => body.focus());
    expect(body).toHaveFocus();
    await user.keyboard("{Control>}k{/Control}");

    expect(await screen.findByRole("dialog")).toHaveAttribute("data-command-menu");
  });

  it("shows the revision of the doc that is open, not the previous doc's", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));

    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );
    expect(await screen.findByTitle("Body revision")).toHaveTextContent("r3");

    await user.click(
      await (
        await explorer()
      ).findByRole("button", {
        name: /^(?!Actions for ).*Engineering runbook/,
      }),
    );
    await waitFor(() => expect(screen.getByTitle("Body revision")).toHaveTextContent("r1"));
  });

  it("creates a doc with a live mutation and opens it", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ store: await seedDocs(), live, mutation });
    await user.click(await railButton("docs"));

    await user.click(await screen.findByRole("button", { name: "New doc in Private" }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(getFunctionName(ref as never)).toBe(getFunctionName(api.docs.createDoc));
    // No literal "Untitled" title: the server stores an empty title and the editor shows a
    // placeholder, so there is nothing to delete before typing.
    expect(args).toMatchObject({
      workspaceId: WORKSPACE_ID,
      scopeKey: USER_SCOPE,
      title: "",
      untitled: true,
    });
  });

  it("names a new folder in an in-app dialog and creates it with a live mutation", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    const prompt = vi.spyOn(window, "prompt");
    await renderShell({ store: await seedDocs(), live, mutation });
    await user.click(await railButton("docs"));

    await user.click(await screen.findByRole("button", { name: "New folder in Workspace" }));
    await user.type(await screen.findByRole("textbox", { name: "Folder name" }), "Specs{Enter}");

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(getFunctionName(ref as never)).toBe(getFunctionName(api.docFolders.createDocFolder));
    expect(args).toMatchObject({ workspaceId: WORKSPACE_ID, scopeKey: "ws", name: "Specs" });
    expect(prompt).not.toHaveBeenCalled();
    prompt.mockRestore();
  });

  it("creates a doc from the New menu, which the docs screen answers, and C creates no doc", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ store: await seedDocs(), live, mutation });
    await user.click(await railButton("docs"));

    // Creating a doc is the rail's New menu; the docs header has no New doc button of its own.
    await panelOf("docs");
    await chooseNew(user, "doc");
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    await chooseNew(user, "doc");
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(2));
    // `C` is create-issue now, never a second doc.
    await user.keyboard("c");
    expect(mutation).toHaveBeenCalledTimes(2);
    for (const [ref, args] of mutation.mock.calls as unknown as [
      unknown,
      Record<string, unknown>,
    ][]) {
      expect(getFunctionName(ref as never)).toBe(getFunctionName(api.docs.createDoc));
      // The workspace docs create in the member's Drafts, never in a shared section.
      expect(args).toMatchObject({ scopeKey: USER_SCOPE, untitled: true });
    }
  });

  it("opens the command menu from Search docs, with the recent docs first", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));

    await user.click(await (await explorer()).findByRole("button", { name: "Search docs" }));
    expect(await screen.findByRole("dialog")).toHaveAttribute("data-command-menu");
    const recent = await screen.findByRole("group", { name: "Recent docs" });
    expect(within(recent).getAllByRole("option")).toHaveLength(3);
    await user.click(within(recent).getByRole("option", { name: /Engineering runbook/ }));

    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(await screen.findByRole("textbox", { name: "Doc title" })).toHaveValue(
      "Engineering runbook",
    );
  });

  it("shows the landing view with no doc open, and its actions run the explorer's own", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    const view = await renderShell({ store: await seedDocs(), live, mutation });
    await user.click(await railButton("docs"));

    const recent = await screen.findByRole("list", { name: "Pick up where you left off" });
    expect(within(recent).getAllByRole("button")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "New doc" })).toHaveAccessibleDescription(
      "starts private",
    );

    await user.click(screen.getByRole("button", { name: "Import Markdown" }));
    expect(await screen.findByLabelText("Choose Markdown files")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await act(async () => view.setStatus({ state: "offline" }));
    expect(screen.getByRole("button", { name: "New doc" })).toBeDisabled();
    expect(screen.getByText(/You are offline/)).toBeInTheDocument();
    await act(async () => view.setStatus({ state: "idle" }));

    await user.click(screen.getByRole("button", { name: "New doc" }));
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(getFunctionName(ref as never)).toBe(getFunctionName(api.docs.createDoc));
    expect(args).toMatchObject({ scopeKey: USER_SCOPE, untitled: true });
  });

  it("says the new doc starts in the team when the home is scoped to one", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    const shell = await renderShell({ store: await seedDocs(), live, mutation });
    await screen.findByRole("heading", { name: "Engineering" });
    act(() =>
      shell.tabs().dispatch({
        type: "go",
        id: "docs-eng",
        location: { kind: "docs", docId: null, tab: "editor", teamId: "t1" },
      }),
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "New doc" })).toHaveAccessibleDescription(
        "starts in Engineering",
      ),
    );
    await user.click(screen.getByRole("button", { name: "New doc" }));
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [, args] = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(args).toMatchObject({ scopeKey: "team:t1" });
  });

  it("lists what others published with their name, and opens the table from All docs", async () => {
    const user = userEvent.setup();
    const store = await seedDocs();
    await store.applyBatch({
      upserts: [
        doc("d1", 1, "ws", "Onboarding", { folderId: "f1", updatedAt: 3 }),
        doc("d2", 2, "team:t1", "Engineering runbook", { updatedAt: 2 }),
        doc("d3", 3, USER_SCOPE, "Private notes", { status: "draft", updatedAt: 1 }),
        doc("d9", 9, "ws", "Launch checklist", { ownerMemberId: "m2", publishedAt: Date.now() }),
      ],
      deletes: [],
    });
    await renderShell({ store, live });
    await user.click(await railButton("docs"));

    const theirs = await screen.findByRole("list", { name: "New from your team" });
    expect(
      within(theirs).getByRole("button", { name: /^(?!Actions for ).*Launch checklist/ }),
    ).toBeInTheDocument();
    expect(await within(theirs).findByTitle("Grace Hopper")).toHaveTextContent("GH");

    await user.click(screen.getByRole("button", { name: "All docs" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("reads its relative times off the minute clock", async () => {
    const user = userEvent.setup();
    const store = await seedDocs();
    await store.applyBatch({
      upserts: [doc("d1", 1, "ws", "Onboarding", { folderId: "f1", updatedAt: Date.now() })],
      deletes: [],
    });
    // Ahead of `Date.now()`, so a landing that reads the time itself cannot show it.
    clock.ahead = 5 * 60_000;
    try {
      await renderShell({ store, live });
      await user.click(await railButton("docs"));
      expect(await screen.findByText("Edited 5 min ago")).toBeInTheDocument();
    } finally {
      clock.ahead = 0;
    }
  });

  it("invites the first doc only once every scope answered", async () => {
    const store = await seedStore({
      scopes: SCOPES,
      cursors: ["ws", "team:t1", USER_SCOPE],
      rows: [...ROWS, row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" })],
    });
    const shell = await renderShell({ store, live });
    await userEvent.setup().click(await railButton("docs"));

    expect(await screen.findByText("Loading docs…")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Write the first one." })).toBeNull();

    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "team:t2", seq: 1 } });
    await shell.refresh();
    expect(
      await screen.findByRole("heading", { name: "Write the first one." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Blank page/ })).toBeEnabled();
  });

  it("imports a .md file picked in the dialog as a private draft with its body", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ store: await seedDocs(), live, mutation });
    await user.click(await railButton("docs"));

    await chooseExplorerNew(user, "Import Markdown…");
    const file = new File(["# Imported plan\n\nBody text"], "plan.md", { type: "text/markdown" });
    await user.upload(await screen.findByLabelText("Choose Markdown files"), file);
    await user.click(await screen.findByRole("button", { name: "Import 1 to drafts" }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(getFunctionName(ref as never)).toBe(getFunctionName(api.docs.createDocWithBody));
    expect(args).toMatchObject({
      workspaceId: WORKSPACE_ID,
      scopeKey: USER_SCOPE,
      title: "Imported plan",
      content: { type: "doc" },
    });
  });

  it("gives the same rows for a file dropped from the file manager as for the picker", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));
    await chooseExplorerNew(user, "Import Markdown…");
    await screen.findByLabelText("Choose Markdown files");

    act(() =>
      nativeDrop.handler?.({
        type: "drop",
        files: [
          { name: "dropped.md", text: "# Dropped doc\n\nBody" },
          { name: "bad.md", text: "ok\n\n<div>x</div>\n" },
        ],
      }),
    );

    const ok = await screen.findByRole("listitem", { name: "dropped.md" });
    expect(within(ok).getByText("Dropped doc")).toBeInTheDocument();
    const bad = screen.getByRole("listitem", { name: "bad.md" });
    expect(within(bad).getByText("raw HTML at line 3 (html)")).toBeInTheDocument();
  });

  it("goes to the Docs home from the title and to the table from the foot", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));
    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );
    expect(await screen.findByRole("textbox", { name: "Doc title" })).toHaveValue("Onboarding");

    await user.click((await explorer()).getByRole("button", { name: "Docs" }));
    expect(
      await screen.findByRole("list", { name: "Pick up where you left off" }),
    ).toBeInTheDocument();

    await user.click((await explorer()).getByRole("button", { name: "All docs as a table" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("orders the docs by last edit when asked, and keeps the choice on the device", async () => {
    const user = userEvent.setup();
    const store = await seedDocs();
    await store.applyBatch({
      upserts: [
        doc("d4", 4, "ws", "Alpha", { updatedAt: 1 }),
        doc("d5", 5, "ws", "Zulu", { updatedAt: 2 }),
      ],
      deletes: [],
    });
    await renderShell({ store, live });
    await user.click(await railButton("docs"));
    const workspace = await (await explorer()).findByRole("region", { name: "Workspace" });
    await within(workspace).findByRole("button", { name: /^(?!Actions for ).*Zulu/ });
    const titles = () =>
      within(workspace)
        .getAllByRole("button", { name: /^(?!Actions for ).*(?:Alpha|Zulu)/ })
        .map((button) => (button.textContent?.includes("Alpha") ? "Alpha" : "Zulu"));
    expect(titles()).toEqual(["Alpha", "Zulu"]);

    await user.click((await explorer()).getByRole("button", { name: "Sort and view options" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Last edited" }));
    expect(titles()).toEqual(["Zulu", "Alpha"]);
    expect(localStorage.getItem("rumik.docs.sort")).toBe("updated");
  });

  it("shows the Knowledge bank table from the Inbox badge", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));

    await user.click(await screen.findByRole("button", { name: "Inbox, 1 unread" }));

    const table = await screen.findByRole("table");
    expect(within(table).getByText("Engineering runbook")).toBeInTheDocument();
    expect(within(table).getByText("Onboarding")).toBeInTheDocument();
  });
});

describe("images in the desktop doc editor", () => {
  it("uploads for the open doc with no team while online, and says so offline", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (...args: unknown[]) => {
      void args;
      return { uploadUrl: "https://up.test/u", attachmentId: "att-1" };
    });
    const view = await renderShell({ store: await seedDocs(), live, mutation });
    await openOnboarding(user);

    await waitFor(() => expect(editor.props?.images).toBeDefined());
    expect(editor.props!.images!.unavailable).toBeNull();
    // The client has no `action` here, so the upload ends after the first step: that step is the
    // one this test reads, to see which root it names.
    await editor
      .props!.images!.upload(new File([new Uint8Array(4)], "a.png", { type: "image/png" }))
      .catch(() => undefined);
    const [ref, args] = mutation.mock.calls.find(
      ([r]) => getFunctionName(r as never) === getFunctionName(api.attachments.generateUploadUrl),
    ) as unknown as [unknown, Record<string, unknown>];
    expect(getFunctionName(ref as never)).toBe("attachments:generateUploadUrl");
    expect(args).toEqual({
      workspaceId: WORKSPACE_ID,
      rootKind: "doc",
      rootId: "d1",
      size: 4,
      contentType: "image/png",
      sha256: expect.any(String),
      fileName: "a.png",
    });

    await act(async () => view.setStatus({ state: "offline" }));
    await waitFor(() =>
      expect(editor.props!.images!.unavailable).toBe("You're offline. Images need a connection."),
    );
  });
});

const issueDocsSeed = (
  issueExtra: Record<string, unknown> = {},
  extraDocs: ReturnType<typeof doc>[] = [],
  options: { cursors?: string[]; teamId?: string } = {},
) => {
  const inTeam = <T,>(value: T): T =>
    options.teamId === undefined
      ? value
      : (JSON.parse(JSON.stringify(value).replace(/\bt1\b/g, options.teamId)) as T);
  return seedStore({
    scopes: inTeam(SCOPES),
    ...(options.cursors === undefined ? {} : { cursors: options.cursors }),
    rows: inTeam([
      ...ROWS.map((entry) =>
        entry.id === "i1"
          ? row("issues", "i1", "team:t1", { ...entry.data, ...issueExtra })
          : entry,
      ),
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
      row("docFolders", "f1", "ws", { name: "Handbook", sortKey: "a" }),
      row("docFolders", "f2", "team:t1", { name: "Specs", sortKey: "a" }),
      doc("d1", 1, "ws", "Onboarding", { folderId: "f1" }),
      doc("d2", 2, "team:t1", "Engineering runbook", {
        status: "in_review",
        folderId: "f2",
      }),
      doc("d3", 3, USER_SCOPE, "Private notes", { status: "draft" }),
      ...extraDocs,
    ]),
  });
};

const activeLocation = (shell: Awaited<ReturnType<typeof renderShell>>) =>
  shell.tabs().active?.location;

const writeCalls = (engine: unknown) =>
  (engine as { write: { mock: { calls: [Record<string, unknown>][] } } }).write.mock.calls.map(
    ([call]) => call,
  );

describe("the Documents section in the desktop peek", () => {
  it("shows loading rows and disables editing until the docs explorer is ready", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      store: await issueDocsSeed({ specDocId: "d1", docIds: ["d2"] }, [], {
        cursors: ["ws", "team:t1", "team:t2"],
      }),
      live,
    });

    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const section = await within(peek).findByRole("region", { name: "Documents" });
    await waitFor(() => expect(within(section).getAllByText("Loading…")).toHaveLength(2));
    expect(section).toHaveAttribute("aria-busy", "true");
    expect(within(section).queryByText("A document you cannot read here")).toBeNull();
    expect(within(section).getByRole("button", { name: "Add document" })).toBeDisabled();

    await user.click(within(section).getAllByRole("button", { name: "Actions for Loading…" })[0]!);
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Remove from issue" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    expect(screen.getByRole("menuitem", { name: "Stop using as spec" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: "Open" }));
    await waitFor(() => expect(activeLocation(shell)).toMatchObject({ kind: "docs", docId: "d1" }));
    expect(
      (shell.engine as unknown as { write: { mock: { calls: unknown[][] } } }).write.mock.calls,
    ).toHaveLength(0);
  });

  it("offers only the docs the team can read in the add picker and writes the first as the spec", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await issueDocsSeed(), live });

    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const section = await within(peek).findByRole("region", { name: "Documents" });
    await user.click(within(section).getByRole("button", { name: "Add document" }));

    const options = (await screen.findAllByRole("option")).map(
      (option) => option.textContent ?? "",
    );
    expect(options.some((text) => text.includes("Onboarding"))).toBe(true);
    expect(options.some((text) => text.includes("Engineering runbook"))).toBe(true);
    expect(options.some((text) => text.includes("Private notes"))).toBe(false);

    await user.click(screen.getByRole("option", { name: /Onboarding/ }));
    await user.click(screen.getByRole("button", { name: "Add 1 document" }));
    await waitFor(() => expect(writeCalls(engine)).toHaveLength(1));
    expect(writeCalls(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { workspaceId: WORKSPACE_ID, issueId: "i1", patch: { specDocId: "d1" } },
    });
  });

  const openAddDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const section = await within(peek).findByRole("region", { name: "Documents" });
    await user.click(within(section).getByRole("button", { name: "Add document" }));
    await screen.findByRole("option", { name: /Onboarding/ });
    const search = screen.getByRole("combobox", { name: /^Title, DOC number/ });
    await waitFor(() => expect(search).toHaveFocus());
    return search;
  };

  it("closes only the add dialog on Escape and leaves the peek open", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await issueDocsSeed(), live });
    await openAddDialog(user);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
  });

  it("creates a document in the issue's team and attaches it after the server answers", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (..._args: unknown[]) => ({ key: "DOC-7" }));
    const teamId = newLogicalId();
    const store = await issueDocsSeed({}, [], { teamId });
    const { engine } = await renderShell({ store, live, mutation, landing: { teamId } });
    const search = await openAddDialog(user);

    await user.type(search, "Retry policy");
    await user.click(screen.getByRole("button", { name: "New document in Engineering" }));

    await waitFor(() => expect(writeCalls(engine)).toHaveLength(1));
    const [, args] = mutation.mock.calls.find(
      ([ref]) => getFunctionName(ref as never) === getFunctionName(api.docs.createDoc),
    ) as [unknown, { docId: string }];
    expect(args).toMatchObject({
      workspaceId: WORKSPACE_ID,
      scopeKey: `team:${teamId}`,
      title: "Retry policy",
    });
    expect(writeCalls(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { specDocId: args.docId } },
    });
  });

  it("turns creating off offline", async () => {
    const user = userEvent.setup();
    const view = await renderShell({ store: await issueDocsSeed(), live });
    await view.setStatus({ state: "offline" });
    await openAddDialog(user);

    const create = screen.getByRole("button", { name: "New document in Engineering" });
    expect(create).toBeDisabled();
    expect(create).toHaveAccessibleDescription(/offline/i);
  });

  it("shows the documents in order with their locations and opens a team document in this tab; Back returns to the peek", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      store: await issueDocsSeed({ specDocId: "d2", docIds: ["d1"] }),
      live,
    });
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const section = await within(peek).findByRole("region", { name: "Documents" });
    const rows = within(section)
      .getAllByRole("button", { name: /^(Engineering runbook|Onboarding)/ })
      .filter(
        (button) =>
          button.textContent?.includes("Engineering runbook") ||
          button.textContent?.includes("Onboarding"),
      );
    expect(rows.map((button) => button.textContent)).toEqual([
      "Engineering runbookSpecEngineering / Specs",
      "OnboardingWorkspace / Handbook",
    ]);

    await user.click(within(section).getByRole("button", { name: /^Engineering runbook/ }));
    await waitFor(() =>
      expect(activeLocation(shell)).toEqual({
        kind: "docs",
        docId: "d2",
        tab: "editor",
        teamId: "t1",
      }),
    );

    act(() => shell.tabs().dispatch({ type: "back" }));
    await waitFor(() =>
      expect(activeLocation(shell)).toEqual({
        kind: "team-issues",
        teamId: "t1",
        layout: "list",
        peekIssueId: "i1",
      }),
    );
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
  });

  it("opens a new tab without leaving the issue on Cmd-click, middle click and the arrow", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      store: await issueDocsSeed({ specDocId: "d2", docIds: ["d1"] }),
      live,
    });
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const section = await within(peek).findByRole("region", { name: "Documents" });
    const row = within(section).getByRole("button", { name: /^Engineering runbook/ });
    const startTab = shell.tabs().active!.tab.id;

    fireEvent.click(row, { metaKey: true });
    await waitFor(() => expect(shell.tabs().state!.tabs).toHaveLength(2));
    expect(shell.tabs().active!.tab.id).toBe(startTab);
    expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", peekIssueId: "i1" });

    const middle = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    row.dispatchEvent(middle);
    await waitFor(() => expect(shell.tabs().state!.tabs).toHaveLength(3));
    expect(shell.tabs().active!.tab.id).toBe(startTab);

    await user.click(
      within(section).getByRole("button", { name: "Open Engineering runbook in a new tab" }),
    );
    await waitFor(() => expect(shell.tabs().state!.tabs).toHaveLength(4));
    expect(shell.tabs().active!.tab.id).toBe(startTab);
    const opened = shell.tabs().state!.tabs.filter((tab) => tab.id !== startTab);
    for (const tab of opened) {
      expect(tab.history[0]).toEqual({
        kind: "docs",
        docId: "d2",
        tab: "editor",
        teamId: "t1",
      });
    }
  });

  it("changes and removes documents offline through the row menu", async () => {
    const user = userEvent.setup();
    const view = await renderShell({
      store: await issueDocsSeed({ specDocId: "d2", docIds: ["d1"] }),
      live,
    });
    await view.setStatus({ state: "offline" });
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("button", { name: "Actions for Onboarding" }));
    await user.click(await screen.findByRole("menuitem", { name: "Use as spec" }));
    await waitFor(() => expect(writeCalls(view.engine)).toHaveLength(1));
    expect(writeCalls(view.engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: {
        workspaceId: WORKSPACE_ID,
        issueId: "i1",
        patch: { specDocId: "d1", docIds: ["d2"] },
      },
    });
    await waitFor(async () =>
      expect((await view.store.getRow("issues", "i1"))?.data).toMatchObject({
        specDocId: "d1",
        docIds: ["d2"],
      }),
    );

    await user.click(
      within(screen.getByRole("complementary", { name: "Issue peek" })).getByRole("button", {
        name: "Actions for Onboarding",
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Stop using as spec" }));
    await waitFor(() => expect(writeCalls(view.engine)).toHaveLength(2));
    expect(writeCalls(view.engine)[1]).toMatchObject({
      fn: "issues:updateIssue",
      args: { patch: { specDocId: null, docIds: ["d1", "d2"] } },
    });
    await waitFor(async () =>
      expect((await view.store.getRow("issues", "i1"))?.data).toMatchObject({
        docIds: ["d1", "d2"],
      }),
    );

    const current = await screen.findByRole("complementary", { name: "Issue peek" });
    await user.click(
      within(current).getByRole("button", { name: "Actions for Engineering runbook" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Remove from issue" }));
    await waitFor(() => expect(writeCalls(view.engine)).toHaveLength(3));
    expect(writeCalls(view.engine)[2]).toMatchObject({
      fn: "issues:updateIssue",
      args: { patch: { docIds: ["d1"] } },
    });
  });

  it("returns to the Home peek on Back after opening a document", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      landing: { location: { kind: "home", filter: "assigned" } },
      store: await issueDocsSeed({ specDocId: "d2" }),
      live,
    });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await user.click(within(peek).getByRole("button", { name: /^Engineering runbook/ }));
    await waitFor(() => expect(activeLocation(shell)).toMatchObject({ kind: "docs", docId: "d2" }));

    act(() => shell.tabs().dispatch({ type: "back" }));
    await waitFor(() =>
      expect(activeLocation(shell)).toEqual({
        kind: "home",
        filter: "assigned",
        peekIssueId: "i1",
      }),
    );
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
  });

  it("resets the expanded section when the peek switches issue", async () => {
    const user = userEvent.setup();
    const ids = ["d1", "d2", "d3", "d4", "d5", "d6", "d7"];
    const store = await issueDocsSeed(
      { specDocId: "d1", docIds: ids.slice(1) },
      ids
        .slice(1)
        .map((id, index) =>
          doc(id, index + 2, "team:t1", `Extra ${index + 2}`, { folderId: "f2" }),
        ),
    );
    const second = ROWS.find((entry) => entry.id === "i2")!;
    await store.applyBatch({
      upserts: [
        row("issues", "i2", "team:t1", {
          ...second.data,
          specDocId: "d1",
          docIds: ids.slice(1),
        }),
      ],
      deletes: [],
    });
    await renderShell({ store, live });
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    let peek = await screen.findByRole("complementary", { name: "Issue peek" });
    let section = await within(peek).findByRole("region", { name: "Documents" });
    await user.click(within(section).getByRole("button", { name: "Show 3 more" }));
    expect(within(section).getAllByRole("listitem")).toHaveLength(7);

    await user.click(within(peek).getByRole("button", { name: "Next issue" }));
    peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await waitFor(() =>
      expect(within(peek).getByDisplayValue("Write the docs")).toBeInTheDocument(),
    );
    section = await within(peek).findByRole("region", { name: "Documents" });
    expect(within(section).getByRole("button", { name: "Show 3 more" })).toBeInTheDocument();
    expect(within(section).getAllByRole("listitem")).toHaveLength(5);
  });

  it("saves an unsaved description before navigating to a document from the peek", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (..._args: unknown[]) => ({ rev: 2 }));
    const shell = await renderShell({
      store: await issueDocsSeed({ specDocId: "d2" }),
      live,
      mutation,
      body: {
        rev: 1,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Steps" }] }],
        },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const editor = within(peek).getByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard("Unsaved notes");
    await user.click(within(peek).getByRole("button", { name: /^Engineering runbook/ }));

    await waitFor(() =>
      expect(
        mutation.mock.calls.some(
          ([ref, args]) =>
            getFunctionName(ref as never) === getFunctionName(api.bodies.saveBody) &&
            JSON.stringify(args).includes("Unsaved notes"),
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(activeLocation(shell)).toMatchObject({ kind: "docs", docId: "d2" }));
  });
});

const paragraphs = (...texts: string[]) => ({
  type: "doc",
  content: texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});
const bodyKey = (docId: string) =>
  `${GET_BODY}|${JSON.stringify({ workspaceId: WORKSPACE_ID, rootKind: "doc", rootId: docId })}`;
const docKeyOf = (docId: string) =>
  `${GET_DOC}|${JSON.stringify({ workspaceId: WORKSPACE_ID, docId })}`;

/** The panel foot has its own status (the sync state), so pick the filter's by its words. */
const statusWith = (text: string) =>
  screen.getAllByRole("status").find((node) => node.textContent?.includes(text)) ??
  (() => {
    throw new Error(`No status says "${text}"`);
  })();

const openOnboarding = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await railButton("docs"));
  await user.click(
    await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
  );
  const editor = await screen.findByRole("textbox", { name: "Doc body" });
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  return editor;
};

describe("offline docs on the desktop (AC11, AC12)", () => {
  it("writes unblurred offline text into the draft on reconnect, then merges it three ways", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (...args: unknown[]) => {
      void args;
      return { rev: 5 };
    });
    const store = await seedDocs();
    const view = await renderShell({ store, live, mutation });
    const editor = await openOnboarding(user);

    await act(async () => view.setStatus({ state: "offline" }));
    // The server moved on while the member was offline: a second paragraph, rev 4.
    cache.set(bodyKey("d1"), { rev: 4, content: paragraphs("Welcome", "Their line") });
    // Typed offline and never blurred: only the reconnect flush can keep it.
    await user.click(editor);
    await user.keyboard("Offline ");
    expect(await store.getOfflineDraft("d1")).toBeNull();
    await act(async () => view.setStatus({ state: "idle" }));

    await waitFor(() => {
      const saves = mutation.mock.calls.filter(
        ([ref]) => getFunctionName(ref as never) === getFunctionName(api.bodies.saveBody),
      );
      expect(saves).toHaveLength(1);
    });
    const [, args] = mutation.mock.calls.find(
      ([ref]) => getFunctionName(ref as never) === getFunctionName(api.bodies.saveBody),
    ) as unknown as [unknown, { baseRev: number; content: unknown }];
    const text = JSON.stringify(args.content);
    expect(args.baseRev).toBe(4);
    expect(text).toContain("Offline");
    expect(text).toContain("Welcome");
    expect(text).toContain("Their line");
    await waitFor(async () => expect(await store.getOfflineDraft("d1")).toBeNull());
  });

  it("keeps an offline draft that loads after the cached server body", async () => {
    const user = userEvent.setup();
    const store = await seedDocs();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 3,
      baseContent: paragraphs("Welcome"),
      draftContent: paragraphs("Offline text"),
      updatedAt: 1,
    });
    await renderShell({ store, live, status: { state: "offline" } });

    await user.click(await railButton("docs"));
    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );

    // The server body is cached from the start; the draft arrives a tick later (an async read).
    const editor = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(editor).toHaveTextContent("Offline text"));
    expect(editor).not.toHaveTextContent("Welcome");
  });
});

describe("ghost links on the desktop (AC13)", () => {
  const ghostBody = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          { type: "wikiLink", attrs: { key: "Ghost Title", kind: "ghost", label: null } },
        ],
      },
    ],
  };
  const ghost = () => document.querySelector('[data-wiki-link="Ghost Title"]') as HTMLElement;
  const names = (mutation: { mock: { calls: unknown[][] } }) =>
    mutation.mock.calls.map(([ref]) => getFunctionName(ref as never));

  it("converts [[Ghost Title]] into the key of the doc made for it, for a writer", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (ref: unknown) =>
      getFunctionName(ref as never) === getFunctionName(api.docs.createDoc)
        ? { docId: "d9", number: 9, key: "DOC-9", rev: 1 }
        : { rev: 4 },
    );
    cache.set(bodyKey("d1"), { rev: 3, content: ghostBody });
    await renderShell({ store: await seedDocs(), live, mutation });
    await openOnboarding(user);
    await waitFor(() => expect(ghost()).not.toBeNull());

    await user.click(ghost());

    // Nothing is written until the writer confirms the title and the place.
    expect(await screen.findByText("Create a new doc")).toBeInTheDocument();
    expect(names(mutation)).not.toContain(getFunctionName(api.docs.createDoc));
    await user.click(screen.getByRole("button", { name: "Create and link" }));

    await waitFor(() => expect(names(mutation)).toContain(getFunctionName(api.bodies.saveBody)));
    const create = mutation.mock.calls.find(
      ([ref]) => getFunctionName(ref as never) === getFunctionName(api.docs.createDoc),
    ) as unknown as [unknown, Record<string, unknown>];
    expect(create[1]).toMatchObject({ scopeKey: "ws", title: "Ghost Title" });
    const save = mutation.mock.calls.find(
      ([ref]) => getFunctionName(ref as never) === getFunctionName(api.bodies.saveBody),
    ) as unknown as [unknown, { content: unknown }];
    expect(JSON.stringify(save[1].content)).toContain("DOC-9");
    expect(JSON.stringify(save[1].content)).not.toContain("ghost");
  });

  it("leaves the ghost alone for a reader", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    cache.set(bodyKey("d1"), { rev: 3, content: ghostBody });
    cache.set(docKeyOf("d1"), {
      id: "d1",
      key: "DOC-1",
      title: "Onboarding",
      status: "published",
      scopeKey: "ws",
      ownerMemberId: "m1",
      tags: [],
      access: "view",
    });
    await renderShell({ store: await seedDocs(), live, mutation });
    await user.click(await railButton("docs"));
    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );
    await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(ghost()).not.toBeNull());

    await user.click(ghost());

    expect(mutation).not.toHaveBeenCalled();
    expect(ghost()).toHaveAttribute("data-kind", "ghost");
  });
});

describe("tags, people and web links in the desktop editor (AC7, AC8)", () => {
  const MENTION_HOST = "mention.rumik.invalid";
  const emptyBody = { type: "doc", content: [{ type: "paragraph" }] };
  const seedMenus = () =>
    seedStore({
      scopes: ["ws", "team:t1", USER_SCOPE],
      rows: [
        ...ROWS,
        row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
        row("members", "m3", "ws", { displayName: "Grace Gone", status: "removed" }),
        row("members", "m4", "ws", { displayName: "Grace Paused", status: "suspended" }),
        doc("d1", 1, "ws", "Onboarding", { tags: ["Launch"] }),
        doc("d2", 2, "team:t1", "Engineering runbook", { tags: ["launch", "infra"] }),
        doc("d3", 3, USER_SCOPE, "Private notes", { status: "draft", tags: ["mine"] }),
        doc("d4", 4, "ws", "Retired", { tags: ["retired"], archivedAt: 9 }),
        // A team the member has not joined: its rows are not in the replica's warm scopes.
        doc("d5", 5, "team:t2", "Ops secrets", { tags: ["secret"] }),
      ],
    });

  it("offers only members the replica lets this viewer mention, and inserts the stable link", async () => {
    const user = userEvent.setup();
    cache.set(bodyKey("d1"), { rev: 3, content: emptyBody });
    await renderShell({ store: await seedMenus(), live });
    const editor = await openOnboarding(user);

    await user.click(editor);
    await user.keyboard("@Gra");

    const grace = await screen.findByRole("option", { name: /Grace Hopper/ });
    const list = grace.closest('[role="listbox"]') as HTMLElement;
    expect(within(list).queryByRole("option", { name: /Grace (Gone|Paused)/ })).toBeNull();
    expect(screen.queryByText(/Grace Gone|Grace Paused/)).not.toBeInTheDocument();
    expect(list.textContent).not.toMatch(/@[\w.]+\.(com|dev)/);

    await user.click(grace);
    const link = await waitFor(() => {
      const found = editor.querySelector(`a[href*="${MENTION_HOST}"]`);
      expect(found).not.toBeNull();
      return found as HTMLAnchorElement;
    });
    // The stored text is neutral; the name is painted at view time (c1c546f).
    expect(link.textContent).toBe("@member");
    expect(link.getAttribute("href")).toContain("/v1/member/m2");
  });

  it("suggests tags only from docs the viewer can read, not archived or unjoined ones", async () => {
    const user = userEvent.setup();
    cache.set(bodyKey("d1"), { rev: 3, content: emptyBody });
    await renderShell({ store: await seedMenus(), live });
    const editor = await openOnboarding(user);
    await user.click(editor);

    await user.keyboard("#");
    await user.keyboard("l");
    const launch = await screen.findByRole("option", { name: /#launch/i });
    const list = launch.closest('[role="listbox"]') as HTMLElement;
    expect(list.textContent).not.toMatch(/secret|retired/i);
    expect(within(list).queryByRole("option", { name: /#mine/ })).not.toBeInTheDocument();

    // A tag only an unjoined team or an archived doc carries is just a new value.
    await user.keyboard("{Backspace}se");
    const secret = await screen.findByRole("option", { name: /New tag “se”/ });
    expect(secret.closest('[role="listbox"]')!.textContent).not.toMatch(/#secret/);
  });

  it("names the external URL action Web link and keeps Link to document apart", async () => {
    const user = userEvent.setup();
    cache.set(bodyKey("d1"), { rev: 3, content: emptyBody });
    await renderShell({ store: await seedMenus(), live });
    const editor = await openOnboarding(user);
    await user.click(editor);

    await user.keyboard("/link");

    const web = await screen.findByRole("option", { name: /Web link/ });
    expect(screen.getByRole("option", { name: /Link to document/ })).toBeInTheDocument();
    await user.click(web);
    const address = await screen.findByLabelText("Address");
    await user.type(address, "javascript:alert(1){Enter}");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Only http, https and mailto/);
    await user.clear(address);
    await user.type(address, "example.com");
    await user.type(screen.getByLabelText("Text"), "Example{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const link = editor.querySelector('a[href="https://example.com"]');
    expect(link?.textContent).toBe("Example");
  });

  it("filters the Knowledge bank by a clicked tag over readable docs only, then clears", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedMenus(), live });
    await openOnboarding(user);

    act(() => menus.onTagFilter?.({ tag: "launch", docId: "d1" }));

    const table = await screen.findByRole("table");
    expect(statusWith("Docs tagged #launch")).toBeInTheDocument();
    expect(within(table).getByText("Onboarding")).toBeInTheDocument();
    expect(within(table).getByText("Engineering runbook")).toBeInTheDocument();
    expect(within(table).queryByText("Private notes")).not.toBeInTheDocument();
    expect(within(table).queryByText("Retired")).not.toBeInTheDocument();
    expect(within(table).queryByText("Ops secrets")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(within(await screen.findByRole("table")).getByText("Private notes")).toBeInTheDocument();
    expect(screen.queryByText(/Docs tagged/)).not.toBeInTheDocument();
  });
});

describe("solo block moves and editor wiring on the desktop", () => {
  const planner = () => editor.props!.blockMovePlanner!;
  const refusal = (reason: string) => ({ enabled: false, reason });

  it("opens for a solo, online writer of the live doc", async () => {
    const user = userEvent.setup();
    cache.set(docKeyOf("d1"), {
      id: "d1",
      key: "DOC-1",
      title: "Onboarding",
      status: "published",
      scopeKey: "ws",
      ownerMemberId: "m1",
      tags: [],
      access: "write",
    });
    await renderShell({ store: await seedDocs(), live });
    await openOnboarding(user);

    await waitFor(() => expect(planner().availability()).toEqual({ enabled: true }));
  });

  it("stays closed while the server reports a live session", async () => {
    const user = userEvent.setup();
    cache.set(docKeyOf("d1"), {
      id: "d1",
      key: "DOC-1",
      title: "Onboarding",
      status: "published",
      scopeKey: "ws",
      ownerMemberId: "m1",
      tags: [],
      access: "write",
      otSession: { epoch: 3 },
    });
    await renderShell({ store: await seedDocs(), live });
    await openOnboarding(user);

    // Give the collab layer time to open a gate it must not open.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(planner().availability().enabled).toBe(false);
  });

  it("stays closed for a reader", async () => {
    const user = userEvent.setup();
    cache.set(docKeyOf("d1"), {
      id: "d1",
      key: "DOC-1",
      title: "Onboarding",
      status: "published",
      scopeKey: "ws",
      ownerMemberId: "m1",
      tags: [],
      access: "view",
    });
    await renderShell({ store: await seedDocs(), live });
    await user.click(await railButton("docs"));
    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );
    await screen.findByRole("textbox", { name: "Doc body" });

    await waitFor(() => expect(editor.props?.blockMovePlanner).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(planner().availability()).toEqual(refusal("read-only"));
  });

  it("closes when the connection drops, without waiting for a new render", async () => {
    const user = userEvent.setup();
    const view = await renderShell({ store: await seedDocs(), live });
    await openOnboarding(user);
    await waitFor(() => expect(planner().availability()).toEqual({ enabled: true }));

    await act(async () => view.setStatus({ state: "offline" }));

    await waitFor(() => expect(planner().availability().enabled).toBe(false));
  });

  describe("with only the Convex socket dropping", () => {
    const writableDoc = () =>
      cache.set(docKeyOf("d1"), {
        id: "d1",
        key: "DOC-1",
        title: "Onboarding",
        status: "published",
        scopeKey: "ws",
        ownerMemberId: "m1",
        tags: [],
        access: "write",
      });
    /** Heartbeats the test answers one by one, as a server that replies when told to. */
    const slowHeartbeats = () => {
      const pending: Array<() => void> = [];
      const mutation = vi.fn(async (ref: unknown) =>
        getFunctionName(ref as never) === "docsPresence:heartbeat"
          ? new Promise((resolve) => pending.push(() => resolve({ sessionToken: "tok" })))
          : {},
      );
      return {
        mutation: mutation as unknown as (...args: unknown[]) => Promise<unknown>,
        beats: () =>
          mutation.mock.calls.filter(
            ([ref]) => getFunctionName(ref as never) === "docsPresence:heartbeat",
          ).length,
        answer: () => act(async () => pending.shift()?.()),
      };
    };

    it("refuses at once when the socket drops while the replica status and the browser stay online", async () => {
      const user = userEvent.setup();
      writableDoc();
      const view = await renderShell({ store: await seedDocs(), live });
      await openOnboarding(user);
      await waitFor(() => expect(planner().availability()).toEqual({ enabled: true }));

      await view.dropSocket();

      expect(navigator.onLine).toBe(true);
      expect(planner().availability().enabled).toBe(false);
    });

    it("refuses the cached session answer after a reconnect, until a heartbeat on the new connection resolves", async () => {
      const user = userEvent.setup();
      writableDoc();
      const beats = slowHeartbeats();
      const view = await renderShell({ store: await seedDocs(), live, mutation: beats.mutation });
      await openOnboarding(user);
      expect(planner().availability().enabled).toBe(false); // nothing confirmed this connection yet
      await beats.answer();
      await waitFor(() => expect(planner().availability()).toEqual({ enabled: true }));

      await view.dropSocket();
      await view.reconnectSocket();

      // The live query still holds "no session" from before the drop: it is not trusted yet.
      expect(beats.beats()).toBe(2);
      expect(planner().availability().enabled).toBe(false);

      await beats.answer();
      await waitFor(() => expect(planner().availability()).toEqual({ enabled: true }));
    });

    it("stays closed after a reconnect that refreshed the doc to a live session", async () => {
      const user = userEvent.setup();
      writableDoc();
      const beats = slowHeartbeats();
      const view = await renderShell({ store: await seedDocs(), live, mutation: beats.mutation });
      await openOnboarding(user);
      await beats.answer();
      await waitFor(() => expect(planner().availability()).toEqual({ enabled: true }));

      await view.dropSocket();
      // Someone else went live while this tab was cut off; the first transition says so.
      cache.set(docKeyOf("d1"), {
        ...(cache.get(docKeyOf("d1")) as object),
        otSession: { epoch: 5 },
      });
      await view.reconnectSocket();
      await view.notifyQueries();
      await beats.answer();

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(planner().availability().enabled).toBe(false);
    });
  });
});

describe("tag filter over unopened docs on the desktop (AC7)", () => {
  it("matches a tag written only in the text of readable docs that were never opened", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", USER_SCOPE],
      rows: [
        ...ROWS,
        row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" }),
        // `inlineTags` is what the server projected from each saved body (5f52606).
        doc("d1", 1, "ws", "Onboarding"),
        doc("d2", 2, "team:t1", "Launch plan", { inlineTags: ["Roadmap"] }),
        doc("d3", 3, "ws", "Retired plan", { inlineTags: ["roadmap"], archivedAt: 9 }),
        doc("d4", 4, "ws", "Unrelated", { inlineTags: ["other"] }),
        // A team the member has not joined: its rows are not in the replica's warm scopes.
        doc("d5", 5, "team:t2", "Ops roadmap", { inlineTags: ["roadmap"] }),
      ],
    });
    await renderShell({ store, live });
    await openOnboarding(user);

    // The click the editor makes on `#roadmap`, as the screen's menus hand it to the view.
    act(() => editor.props!.menus.onTagClick("roadmap", { tag: "roadmap", from: 1, to: 9 }));

    const table = await screen.findByRole("table");
    expect(statusWith("Docs tagged #roadmap")).toBeInTheDocument();
    expect(within(table).getByText("Onboarding")).toBeInTheDocument();
    expect(within(table).getByText("Launch plan")).toBeInTheDocument();
    for (const hidden of ["Retired plan", "Unrelated", "Ops roadmap"]) {
      expect(within(table).queryByText(hidden)).not.toBeInTheDocument();
    }
  });
});

describe("tag writes and the Knowledge bank search on the desktop", () => {
  async function openOnboarding(updateDoc: (args: unknown) => Promise<unknown>) {
    const user = userEvent.setup();
    // The client sends other mutations too (presence): only the doc writes are counted.
    const mutation = async (ref: unknown, args: unknown) =>
      getFunctionName(ref as never) === getFunctionName(api.docs.updateDoc) ? updateDoc(args) : {};
    await renderShell({ store: await seedDocs(), live, mutation: mutation as never });
    await user.click(await railButton("docs"));
    await user.click(
      await (await explorer()).findByRole("button", { name: /^(?!Actions for ).*Onboarding/ }),
    );
    await screen.findByRole("textbox", { name: "Doc title" });
    const addTag = async (tag: string) => {
      await user.click(screen.getByRole("button", { name: "Add tag" }));
      await user.type(screen.getByRole("textbox", { name: "New tag" }), `${tag}{Enter}`);
    };
    return { addTag };
  }

  const patches = (updateDoc: { mock: { calls: unknown[][] } }) =>
    updateDoc.mock.calls.map((call) => (call[0] as { patch?: unknown }).patch);

  it("keeps a saved tag, and builds on it, while the doc is behind the saved revision", async () => {
    const updateDoc = vi.fn(async (_args: unknown) => ({ rev: 2 }));
    const { addTag } = await openOnboarding(updateDoc);

    await addTag("launch");
    await waitFor(() => expect(updateDoc).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Remove tag launch" })).toBeInTheDocument();
    await addTag("infra");

    await waitFor(() =>
      expect(patches(updateDoc)).toEqual([{ tags: ["launch"] }, { tags: ["launch", "infra"] }]),
    );
  });

  it("leaves a refused tag's message readable when the queued write starts", async () => {
    const settle: { resolve(value: unknown): void; reject(error: Error): void }[] = [];
    const updateDoc = vi.fn(
      (_args: unknown) =>
        new Promise((resolve, reject) => {
          settle.push({ resolve, reject });
        }),
    );
    const { addTag } = await openOnboarding(updateDoc);
    await addTag("alpha");
    await addTag("beta");
    await waitFor(() => expect(updateDoc).toHaveBeenCalledTimes(1));

    await act(async () => settle[0]!.reject(new Error("the tag was refused")));
    await waitFor(() => expect(updateDoc).toHaveBeenCalledTimes(2));
    await act(async () => settle[1]!.resolve({ rev: 2 }));
    const refused = errorMessage(new Error());
    expect(screen.getByText(refused)).toBeInTheDocument();

    // The member's next edit clears it.
    await addTag("gamma");
    expect(screen.queryByText(refused)).toBeNull();
  });

  it("lists the issues that use the document in Used in, with status and Spec", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocsWithLinks(), live });
    await user.click(await railButton("docs"));
    await user.click(
      await (
        await explorer()
      ).findByRole("button", { name: /^(?!Actions for ).*Engineering runbook/ }),
    );
    await screen.findByRole("textbox", { name: "Doc title" });
    const inspector = within(
      screen.getByRole("complementary", { name: "Inspector", hidden: true }),
    );
    await waitFor(() =>
      expect(inspector.getByRole("heading", { name: "Used in 2" })).toBeInTheDocument(),
    );
    expect(inspector.getByRole("img", { name: "In Progress" })).toBeInTheDocument();
    expect(inspector.getByRole("img", { name: "Todo" })).toBeInTheDocument();
    const specRow = inspector.getByRole("button", { name: "Open RUM-7: Fix login redirect" });
    expect(specRow).toHaveTextContent("Spec");
    const attachmentRow = inspector.getByRole("button", { name: "Open RUM-8: Write the docs" });
    expect(attachmentRow).not.toHaveTextContent("Spec");
    expect(inspector.queryByRole("button", { name: /Archived login thing/ })).toBeNull();
  });

  it("shows the spec issue as Linked ticket even when an attachment sorts before it", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedDocsWithSpecAfterAttachment(), live });
    await user.click(await railButton("docs"));
    await user.click(
      await (
        await explorer()
      ).findByRole("button", { name: /^(?!Actions for ).*Engineering runbook/ }),
    );
    await screen.findByRole("textbox", { name: "Doc title" });
    const properties = within(await screen.findByRole("group", { name: "Properties" }));
    await waitFor(() =>
      expect(
        properties.getByRole("button", { name: "Open RUM-8: Write the docs" }),
      ).toBeInTheDocument(),
    );
    expect(properties.queryByRole("button", { name: /Open RUM-7/ })).toBeNull();
  });

  it("shows a picked status before the server answers, and goes back when refused", async () => {
    let refuse: (error: Error) => void = () => {};
    const updateDoc = vi.fn(
      (_args: unknown) =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    await openOnboarding(updateDoc);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Status: Published" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Deprecated" }));

    expect(screen.getByRole("button", { name: "Status: Deprecated" })).toBeInTheDocument();
    const inspector = within(
      screen.getByRole("complementary", { name: "Inspector", hidden: true }),
    );
    expect(inspector.getByText("Deprecated")).toBeInTheDocument();
    await waitFor(() => expect(patches(updateDoc)).toEqual([{ status: "deprecated" }]));

    await act(async () => refuse(new Error("refused")));

    expect(screen.getByRole("button", { name: "Status: Published" })).toBeInTheDocument();
    expect(inspector.getByText("Published")).toBeInTheDocument();
    const refused = errorMessage(new Error());
    expect(screen.getByText(refused)).toBeInTheDocument();

    // The member's next pick clears it.
    await user.click(screen.getByRole("menuitemradio", { name: "In review" }));
    expect(screen.queryByText(refused)).toBeNull();
  });

  it("finds a doc shared with the team by its key", async () => {
    const user = userEvent.setup();
    const store = await seedDocs();
    await store.applyBatch({
      upserts: [
        row("docGrants", "g1", "team:t1", {
          docId: "d9",
          sourceTeamId: "t9",
          granteeTeamId: "t1",
          role: "view",
          docNumber: 9,
          docTitle: "Ops policy",
          docStatus: "published",
        }),
      ],
      deletes: [],
    });
    await renderShell({ store, live });
    await user.click(await railButton("docs"));
    await user.click(screen.getByRole("button", { name: "Inbox, 1 unread" }));
    const table = await screen.findByRole("table");
    expect(await within(table).findByText("Ops policy")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Search the knowledge bank"), "DOC-9");

    // The table may be swapped for its empty state while the query is typed: read it again.
    await waitFor(() => {
      const shown = within(screen.getByRole("table"));
      expect(shown.queryByText("Onboarding")).toBeNull();
      expect(shown.getByText("Ops policy")).toBeInTheDocument();
    });
  });
});

describe("desktop share popover audience", () => {
  const LIST_GRANTS = getFunctionName(api.docGrants.listDocGrants);
  const LIST_TEAMS = getFunctionName(api.teams.listTeams);

  const seedTeamDoc = async () => {
    const store = await seedDocs();
    await store.applyBatch({
      upserts: [
        row("teamMembers", "tm1", "ws", { teamId: "t1", memberId: "m1", role: "member" }),
        row("teamMembers", "tm2", "ws", { teamId: "t1", memberId: "m2", role: "member" }),
      ],
      deletes: [],
    });
    return store;
  };

  it("shows who can see the doc online, including active team members and granted teams", async () => {
    const user = userEvent.setup();
    const store = await seedTeamDoc();
    const grants = [{ id: "g1", granteeTeamId: "t2", role: "view" as const }];
    const teams = [
      { teamId: "t1", name: "Engineering" },
      { teamId: "t2", name: "Operations" },
    ];
    const liveWithGrants = (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as never);
      if (name === LIST_GRANTS) return grants;
      if (name === LIST_TEAMS) return teams;
      return live(ref, args);
    };
    await renderShell({ store, live: liveWithGrants });
    await user.click(await railButton("docs"));
    await user.click(
      await (
        await explorer()
      ).findByRole("button", {
        name: /^(?!Actions for ).*Engineering runbook/,
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Share" }));

    const dialog = await screen.findByRole("dialog", { name: "Share doc" });
    const audience = await within(dialog).findByRole("region", { name: "Who can see this" });
    expect(audience).toHaveTextContent(
      "Members of ENG (2) · admins can read · shared with OPS (view)",
    );
  });

  it("shows the scope part and offline sharing note when offline", async () => {
    const user = userEvent.setup();
    const store = await seedTeamDoc();
    await renderShell({ store, live, status: { state: "offline" } });
    await user.click(await railButton("docs"));
    await user.click(
      await (
        await explorer()
      ).findByRole("button", {
        name: /^(?!Actions for ).*Engineering runbook/,
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Share" }));

    const dialog = await screen.findByRole("dialog", { name: "Share doc" });
    const audience = await within(dialog).findByRole("region", { name: "Who can see this" });
    expect(audience).toHaveTextContent("Members of ENG (2) · admins can read");
    expect(audience).toHaveTextContent("The sharing list needs a connection.");
  });
});

describe("the Welcome to Docs tour on the desktop", () => {
  const KEY = "rumik.docs.tour.w1.m1";
  const tourContent = () => markdownToProsemirror(DOCS_TOUR_MARKDOWN).content;
  /** The tour doc the server answers for, once a test says which id it is. */
  let tourDocId = "";
  const mutation = vi.fn(async (_ref: unknown, _args: unknown): Promise<unknown> => ({}));
  const calls = () =>
    mutation.mock.calls.map(([ref, args]) => ({
      name: getFunctionName(ref as never),
      args: args as Record<string, unknown>,
    }));
  const creates = () =>
    calls().filter((call) => call.name === getFunctionName(api.docs.createDocWithBody));

  const answerTour = (ref: unknown, args: unknown) => {
    const name = getFunctionName(ref as never);
    const { docId, rootId } = args as { docId?: string; rootId?: string };
    if (name === GET_DOC && docId === "d5") return null;
    if (name === GET_DOC && docId === tourDocId) {
      return {
        id: docId,
        key: "DOC-7",
        title: "Welcome to Docs",
        status: "draft",
        scopeKey: USER_SCOPE,
        ownerMemberId: "m1",
        tags: [],
        access: "write",
        rev: 1,
      };
    }
    if (name === GET_BODY && rootId === tourDocId) return { rev: 1, content: tourContent() };
    return answer(ref, args);
  };
  const liveTour = (ref: unknown, args: unknown) => {
    const key = `${getFunctionName(ref as never)}|${JSON.stringify(args)}`;
    if (!cache.has(key)) cache.set(key, answerTour(ref, args));
    return cache.get(key);
  };

  const noDocs = () =>
    seedStore({
      scopes: SCOPES,
      rows: [...ROWS, row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" })],
    });
  const openDocs = async (store: Awaited<ReturnType<typeof noDocs>>) => {
    const shell = await renderShell({ store, live: liveTour, mutation });
    await userEvent.setup().click(await railButton("docs"));
    return shell;
  };
  const hero = () =>
    screen.findByRole("button", { name: /Start with a doc that shows you around/ });
  const restored = (docId: string) =>
    ({ location: { kind: "docs", docId, tab: "editor" } }) as const;
  const boxes = async () => {
    const body = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(body).toHaveAttribute("contenteditable", "true"));
    return within(body).getAllByRole("checkbox");
  };
  const progress = () => screen.getByText(/of 4$/, { selector: '[role="status"]' });
  const openTour = async () => {
    tourDocId = "d7";
    localStorage.setItem(KEY, "d7");
    const shell = await renderShell({
      store: await seedDocs(),
      live: liveTour,
      mutation,
      landing: restored("d7"),
    });
    await boxes();
    return shell;
  };

  beforeEach(() => {
    resetDocsTour();
    tourDocId = "";
    mutation.mockReset().mockImplementation(async (_ref, args) => {
      tourDocId = (args as { docId?: string }).docId ?? tourDocId;
      return {};
    });
  });
  afterEach(() => resetDocsTour());

  it("creates the tour in private drafts, opens it and shows its progress", async () => {
    const shell = await openDocs(await noDocs());
    await userEvent.setup().click(await hero());

    await boxes();
    expect(creates()).toHaveLength(1);
    expect(creates()[0]!.args).toMatchObject({
      workspaceId: WORKSPACE_ID,
      scopeKey: USER_SCOPE,
      title: "Welcome to Docs",
      content: tourContent(),
    });
    expect(shell.engine.syncOnce).toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBe(creates()[0]!.args.docId);
    expect(progress()).toHaveTextContent("0 of 4");
  });

  it("makes one doc from a double press", async () => {
    mutation.mockImplementation(() => new Promise(() => undefined));
    await openDocs(await noDocs());
    const button = await hero();
    await userEvent.setup().dblClick(button);
    expect(creates()).toHaveLength(1);
    expect(button).toBeDisabled();
  });

  it("does not pull back a member who left for Issues while the doc was made", async () => {
    let answer: () => void = () => undefined;
    mutation.mockImplementation((_ref, args) => {
      tourDocId = (args as { docId: string }).docId;
      return new Promise((resolve) => (answer = () => resolve({})));
    });
    const shell = await openDocs(await noDocs());
    const user = userEvent.setup();
    await user.click(await hero());

    await user.click(await railButton("issues"));
    await act(async () => answer());

    await waitFor(() => expect(shell.engine.syncOnce).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("textbox", { name: "Doc body" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Doc title" })).toBeNull();
    expect(localStorage.getItem(KEY)).toBe(tourDocId);
  });

  it("replays the same write on a retry after an error", async () => {
    mutation.mockRejectedValueOnce(new Error("The connection dropped."));
    await openDocs(await noDocs());
    const user = userEvent.setup();
    await user.click(await hero());
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await user.click(await hero());
    await waitFor(() => expect(creates()).toHaveLength(2));
    expect(creates()[1]!.args).toEqual(creates()[0]!.args);
  });

  it("cannot start offline", async () => {
    const shell = await openDocs(await noDocs());
    const button = await hero();
    await act(async () => shell.setStatus({ state: "offline" }));
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/You are offline/);
    await userEvent.setup().click(button);
    expect(mutation).not.toHaveBeenCalled();
  });

  it("counts the ticked boxes, and hides for good on Skip", async () => {
    const shell = await openTour();
    const user = userEvent.setup();
    expect(progress()).toHaveTextContent("0 of 4");
    const [first, second] = await boxes();
    await user.click(first!);
    await user.click(second!);
    expect(progress()).toHaveTextContent("2 of 4");

    await user.click(screen.getByRole("button", { name: "Skip the tour" }));
    expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    await user.click((await boxes())[2]!);
    await shell.refresh();
    expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
  });

  it("closes with Write your own or Keep this doc at four of four", async () => {
    await openTour();
    const user = userEvent.setup();
    expect(screen.queryByText("That is all of Docs.")).toBeNull();
    for (const box of await boxes()) await user.click(box);
    expect(screen.getByText("That is all of Docs.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep this doc" }));
    expect(screen.queryByText("That is all of Docs.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("starts another doc from Write your own", async () => {
    await openTour();
    const user = userEvent.setup();
    for (const box of await boxes()) await user.click(box);
    mutation.mockClear();
    await user.click(screen.getByRole("button", { name: "Write your own" }));
    await waitFor(() =>
      expect(calls().map((call) => call.name)).toContain(getFunctionName(api.docs.createDoc)),
    );
  });

  it.each(["Skip the tour", "Keep this doc"])(
    "leaves the focus in the doc's text after %s",
    async (name) => {
      // The ticks are saved: the server answers with the new body revision.
      let rev = 1;
      mutation.mockImplementation(async () => ({ rev: ++rev }));
      await openTour();
      const user = userEvent.setup();
      for (const box of await boxes()) await user.click(box);
      screen.getByRole("button", { name }).focus();
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Doc body" }));
    },
  );

  it("shows no strip above another doc", async () => {
    tourDocId = "d7";
    localStorage.setItem(KEY, "d2");
    await renderShell({
      store: await seedDocs(),
      live: liveTour,
      mutation,
      landing: restored("d7"),
    });
    await boxes();
    expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
    expect(localStorage.getItem(KEY)).toBe("d2");
  });

  it("forgets a tour doc that is gone", async () => {
    localStorage.setItem(KEY, "d5");
    await renderShell({ store: await noDocs(), live: liveTour, landing: restored("d5") });
    expect(await screen.findByText("Doc not found, or you cannot read it.")).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it("does not forget the tour while the replica is still loading", async () => {
    localStorage.setItem(KEY, "d5");
    const store = await seedStore({
      scopes: SCOPES,
      cursors: ["ws", "team:t1", "team:t2"],
      rows: [...ROWS, row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1" })],
    });
    const shell = await renderShell({ store, live: liveTour, landing: restored("d5") });
    expect(await screen.findByText("Doc not found, or you cannot read it.")).toBeInTheDocument();
    await shell.refresh();
    expect(localStorage.getItem(KEY)).toBe("d5");

    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: USER_SCOPE, seq: 1 } });
    await shell.refresh();
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });
});
