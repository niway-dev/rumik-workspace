import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Profiler, useState } from "react";
import type { Editor } from "@tiptap/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DOCS_TOUR_MARKDOWN } from "@rumik/domain/docs";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { markdownToProsemirror } from "@rumik/markdown";
import { CommandRegistryProvider, resetDocsTour, useCommandHandler } from "@rumik/web-ui";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "../../issues/__tests__/replicaFixtures";

type Answers = Record<string, unknown>;

// What the tests steer: the online flag, what each query answers and what each mutation does.
const h = vi.hoisted(() => ({
  online: true,
  queries: {} as Record<string, unknown>,
  convexQueries: {} as Record<string, (args: unknown) => unknown>,
  mutations: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  collab: {
    active: false,
    presence: undefined as { members: string[]; sessions: number } | undefined,
    // The collab layer's own answers, steered by the tests (see the `useDocCollab` mock below).
    solo: true,
    options: null as null | {
      connection?: unknown;
      enabled: boolean;
      otSessionEpoch: number | undefined;
      otSessionKnown?: boolean;
    },
  },
  // The props the screen hands the Docs editor, as of its last render.
  editor: {
    props: null as null | import("@rumik/web-ui").DocsPageEditorProps,
  },
}));

// The router's own navigate, so a test can read where the screen sent the member.
const routerNavigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => routerNavigate,
  // Read by the command menu, for the test that renders it beside the screen.
  useLocation: () => ({ pathname: "/w/acme/team/CORE/docs" }),
  useParams: () => ({ slug: "acme" }),
  useSearch: () => ({}),
}));
// Navigation is steered by the test: a click on a tag asks the screen to open the Knowledge bank.
const nav = vi.hoisted(() => {
  const state = {
    go: null as null | ((next: { doc?: string; tab: "editor" | "table" }) => void),
    onTagFilter: null as null | ((filter: { tag: string; docId: string }) => void),
  };
  return { state, goDocs: (next: { doc?: string; tab: "editor" | "table" }) => state.go?.(next) };
});
vi.mock("@/lib/docs/use-docs-navigate", () => ({ useDocsNavigate: () => nav.goDocs }));
vi.mock("@rumik/web-ui", async (importOriginal) => {
  const original = await importOriginal<typeof import("@rumik/web-ui")>();
  const React = await import("react");
  return {
    ...original,
    // The real editor, with its props recorded: what the screen wires is read from here.
    DocsPageEditor: React.forwardRef<
      import("@rumik/web-ui").DescriptionEditorHandle,
      import("@rumik/web-ui").DocsPageEditorProps
    >(function SpiedDocsPageEditor(props, ref) {
      h.editor.props = props;
      return React.createElement(original.DocsPageEditor, { ...props, ref });
    }),
    useDocsEditorMenus: (options: Parameters<typeof original.useDocsEditorMenus>[0]) => {
      nav.state.onTagFilter = options.onTagFilter;
      return original.useDocsEditorMenus(options);
    },
  };
});
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const data = h.queries[getFunctionName(options.queryKey[1] as never)];
    return { data, isError: false, refetch: async () => ({ data, isError: false }) };
  },
}));
// One client for the whole run, as the real provider hands one out: the screen passes it to the
// collab layer and the planner as the real socket.
const convexClient = vi.hoisted(() => ({
  query: async (_ref: never, _args: unknown): Promise<unknown> => undefined,
  mutation: async (_ref: never, _args: unknown): Promise<unknown> => undefined,
  connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
}));
vi.mock("convex/react", () => ({
  useConvex: () => convexClient,
  useMutation: (ref: never) => {
    const name = getFunctionName(ref);
    return async (args: Record<string, unknown>) => {
      const handler = h.mutations[name];
      if (handler === undefined) throw new Error(`unexpected mutation ${name}`);
      return handler(args);
    };
  },
}));
// The live-editing transport is covered by the sync-react suite: here its state is steered.
vi.mock("@rumik/sync-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/sync-react")>()),
  useDocCollab: (options: NonNullable<typeof h.collab.options>) => {
    h.collab.options = options;
    return {
      active: h.collab.active,
      presence: h.collab.presence,
      flush: async () => "clean" as const,
      hasUnsynced: () => false,
      // The documented contract of `useDocCollab.canMoveSolo` (6ad53d1), read from the options the
      // screen passed: an enabled editor, a known answer and no live session. The collab suite
      // covers the real hook; this proves the screen feeds it the right facts.
      // The socket rules (a dropped or reconnected Convex socket) live in the real hook:
      // `use-doc-collab.test.tsx` and `socket-freshness.test.ts` cover them.
      canMoveSolo: () =>
        h.collab.solo &&
        h.collab.options?.connection === convexClient &&
        h.collab.options?.enabled === true &&
        h.collab.options.otSessionKnown === true &&
        h.collab.options.otSessionEpoch === undefined,
    };
  },
}));

import { WorkspaceCommandMenu } from "@/components/command-menu/workspace-commands";
import { DocsScreen } from "../docs-screen";

// The client's own methods read the hoisted test state.
convexClient.query = async (ref: never, args: unknown) =>
  h.convexQueries[getFunctionName(ref)]?.(args);
convexClient.mutation = async (ref: never, args: unknown) => {
  const name = getFunctionName(ref);
  const handler = h.mutations[name];
  if (handler === undefined) throw new Error(`unexpected mutation ${name}`);
  return handler(args as Record<string, unknown>);
};
import { toast } from "sonner";

beforeAll(() => {
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => h.online });
});

const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(paragraph) });
const ghostDoc = {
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

const docView = (access: "write" | "view") => ({
  id: "d1",
  scopeKey: TEAM_SCOPE,
  number: 1,
  key: "DOC-1",
  title: "Runbook",
  status: "draft",
  tags: [] as string[],
  ownerMemberId: "m1",
  access,
  rev: 1,
});

async function seeded() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [], "user:m1");
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", { key: team.key, name: team.name }),
      row("docs", "d1", TEAM_SCOPE, {
        number: 1,
        title: "Runbook",
        status: "draft",
        ownerMemberId: "m1",
        tags: [],
      }),
    ],
    deletes: [],
  });
  return store;
}

async function seededLinks(issues: ReturnType<typeof issueRow>[]) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, issues, "user:m1");
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", { key: team.key, name: team.name }),
      row("statuses", "s2", TEAM_SCOPE, {
        teamId: TEAM_ID,
        name: "In Progress",
        category: "started",
        position: 1,
      }),
      row("docs", "d1", TEAM_SCOPE, {
        number: 1,
        title: "Runbook",
        status: "draft",
        ownerMemberId: "m1",
        tags: [],
      }),
    ],
    deletes: [],
  });
  return store;
}

const seededUsedIn = () =>
  seededLinks([
    issueRow("i1", 11, { title: "Tiered sync: HOT, WARM and COLD", specDocId: "d1" }),
    issueRow("i2", 12, { title: "Delta pull cursor", docIds: ["d1"], statusId: "s2" }),
    issueRow("i3", 13, { title: "Archived issue", specDocId: "d1", archivedAt: 5 }),
    issueRow("i4", 14, { title: "Does not use it" }),
  ]);

const renderScreen = (store: MemoryLocalStore) =>
  renderInSync(
    <DocsScreen
      slug="acme"
      workspaceId="w1"
      teamKey="CORE"
      teamId={TEAM_ID}
      search={{ doc: "d1", tab: "editor" }}
    />,
    store,
  );

const setOnline = (online: boolean) =>
  act(() => {
    h.online = online;
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  });

const body = () => screen.findByRole("textbox", { name: "Doc body" });
const editableBody = async () => {
  const editor = await body();
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  return editor;
};

const saveBody = vi.fn();
const createDoc = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  h.online = true;
  h.collab.active = false;
  h.collab.presence = undefined;
  h.collab.solo = true;
  h.collab.options = null;
  h.editor.props = null;
  saveBody.mockImplementation(async () => ({ rev: 5 }));
  createDoc.mockImplementation(async () => ({ docId: "d9", number: 9, key: "DOC-9", rev: 1 }));
  const answers: Answers = {
    "docs:getDoc": docView("write"),
    "bodies:getBody": { rev: 3, content: doc("Loaded") },
    "docGrants:listDocGrants": [],
    "teams:listTeams": [
      { teamId: TEAM_ID, name: "Core" },
      { teamId: "0190a000-0000-7000-8000-000000000002", name: "Ops" },
    ],
  };
  h.queries = answers;
  h.convexQueries = {
    "bodies:getBody": () => ({ rev: 3, content: doc("Loaded") }),
    "docs:getDoc": () => docView("write"),
  };
  h.mutations = {
    "bodies:saveBody": (args) => saveBody(args),
    "docs:createDoc": (args) => createDoc(args),
    "docGrants:grantToTeam": () => ({}),
  };
});

describe("DocsScreen: offline edits and reconnect", () => {
  it("has no axe violations", async () => {
    renderScreen(await seeded());
    await editableBody();
    await expectNoAxeViolations(document.body);
  });

  it("writes unblurred offline text into the draft on reconnect, then merges it three ways", async () => {
    const store = await seeded();
    // The server moved on while the member was offline: a second paragraph, rev 4.
    h.convexQueries["bodies:getBody"] = () => ({ rev: 4, content: doc("Loaded", "Their line") });
    const user = userEvent.setup();
    renderScreen(store);

    await user.click(await editableBody());
    await setOnline(false);
    // Typed offline and never blurred: only the reconnect flush can keep it.
    await user.keyboard("Offline ");
    expect(await store.getOfflineDraft("d1")).toBeNull();
    await setOnline(true);

    // The flush wrote the text into the draft over the rev 3 it started from (raw `saveBody` would
    // have been sent over rev 3 and lost "Their line"); the merge then published all three.
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    const saved = saveBody.mock.calls[0]![0] as { baseRev: number; content: unknown };
    const text = JSON.stringify(saved.content);
    expect(saved.baseRev).toBe(4);
    expect(text).toContain("Offline");
    expect(text).toContain("Loaded");
    expect(text).toContain("Their line");
    await waitFor(async () => expect(await store.getOfflineDraft("d1")).toBeNull());
    expect(toast.success).toHaveBeenCalledWith("Your offline edits were merged and published");
  });

  it("keeps an offline draft that loads after the cached server body", async () => {
    const store = await seeded();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: TEAM_SCOPE,
      baseBodyRev: 3,
      baseContent: doc("Loaded"),
      draftContent: doc("Offline text"),
      updatedAt: 1,
    });
    h.online = false;
    renderScreen(store);

    // The server body is cached from the start; the draft arrives a tick later (an async read).
    const editor = await body();
    await waitFor(() => expect(editor).toHaveTextContent("Offline text"));
    expect(editor).not.toHaveTextContent("Loaded");
    expect(editor).toHaveAttribute("contenteditable", "true");
  });

  it("opens a doc offline from the replica when it has no live answer", async () => {
    const store = await seeded();
    h.online = false;
    h.queries["docs:getDoc"] = undefined;
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: TEAM_SCOPE,
      baseBodyRev: 3,
      baseContent: doc("Loaded"),
      draftContent: doc("Saved offline"),
      updatedAt: 1,
    });
    renderScreen(store);

    expect(await screen.findByRole("textbox", { name: "Doc title" })).toHaveValue("Runbook");
    expect(await body()).toHaveTextContent("Saved offline");
  });

  it("shows the unavailable message when getDoc answers null instead of staying on Loading", async () => {
    const store = await seeded();
    h.online = true;
    h.queries["docs:getDoc"] = null;
    renderScreen(store);

    expect(await screen.findByText("Doc not found, or you cannot read it.")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Doc body" })).not.toBeInTheDocument();
  });

  it("stays on Loading while getDoc has not answered yet online", async () => {
    const store = await seeded();
    h.online = true;
    h.queries["docs:getDoc"] = undefined;
    renderScreen(store);

    expect(await screen.findByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("Doc not found, or you cannot read it.")).not.toBeInTheDocument();
  });
});

describe("DocsScreen: doc draft and agent proposal review", () => {
  it("shows the offline-conflict banner and tab, resolves the merge and publishes", async () => {
    const store = await seeded();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: TEAM_SCOPE,
      baseBodyRev: 3,
      baseContent: doc("Loaded"),
      draftContent: doc("Offline text"),
      updatedAt: 1,
    });
    h.convexQueries["bodies:getBody"] = () => ({
      rev: 4,
      content: doc("Team text", "Their line"),
    });
    const user = userEvent.setup();
    renderScreen(store);

    expect(
      await screen.findByText("Your offline edits conflict with changes from your team."),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Offline conflict 1" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "See changes" }));

    expect(await screen.findByText(/You edited this offline/)).toBeInTheDocument();
    for (const keep of screen.queryAllByRole("button", { name: /published version/i })) {
      await user.click(keep);
    }
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    const saved = saveBody.mock.calls[0]![0] as { baseRev: number; content: unknown };
    expect(saved.baseRev).toBe(4);
    expect(JSON.stringify(saved.content)).toContain("Team text");
    expect(JSON.stringify(saved.content)).toContain("Their line");
    await waitFor(async () => expect(await store.getOfflineDraft("d1")).toBeNull());
  });

  const seedProposal = async (store: MemoryLocalStore) => {
    await store.applyBatch({
      upserts: [
        row("changesets", "cs1", "user:m1", {
          status: "open",
          source: "cli",
          name: "docs push: DOC-1",
          updatedAt: 10,
        }),
        row("changesetOps", "op1", "user:m1", {
          changesetId: "cs1",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 3,
          patch: {
            contentJson: JSON.stringify(doc("Proposed")),
            baseContentJson: JSON.stringify(doc("Loaded")),
          },
        }),
      ],
      deletes: [],
    });
  };

  it("reviews a pending agent proposal, publishes it and discards the changeset", async () => {
    const store = await seeded();
    await seedProposal(store);
    const discard = vi.fn(async (_args: Record<string, unknown>) => null);
    h.mutations["changesets:discardChangeset"] = (args) => discard(args);
    const user = userEvent.setup();
    renderScreen(store);

    expect(await screen.findByRole("tab", { name: "Agent proposal" })).toBeInTheDocument();
    expect(
      await screen.findByText("An agent proposed changes to this doc (docs push: DOC-1)."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "See changes" }));
    expect(await screen.findByText("No conflicts: ready to publish")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(saveBody.mock.calls[0]![0].content)).toContain("Proposed");
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
    expect(discard).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        changesetId: "cs1",
        operationId: expect.any(String),
      }),
    );
  });

  it("rejects an agent proposal without saving the body", async () => {
    const store = await seeded();
    await seedProposal(store);
    const discard = vi.fn(async (_args: Record<string, unknown>) => null);
    h.mutations["changesets:discardChangeset"] = (args) => discard(args);
    const user = userEvent.setup();
    renderScreen(store);

    await user.click(await screen.findByRole("button", { name: "See changes" }));
    await user.click(await screen.findByRole("button", { name: "Reject proposal" }));
    const confirmRegion = await screen.findByRole("region", { name: "Confirm discard" });
    await user.click(within(confirmRegion).getByRole("button", { name: "Reject proposal" }));
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
    expect(discard).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1", changesetId: "cs1" }),
    );
    expect(saveBody).not.toHaveBeenCalled();
  });

  it("shows a failed proposal discard after publish and retries it with Try again", async () => {
    const store = await seeded();
    await seedProposal(store);
    const discard = vi
      .fn(async (_args: Record<string, unknown>) => null)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(null);
    h.mutations["changesets:discardChangeset"] = (args) => discard(args);
    const user = userEvent.setup();
    renderScreen(store);

    await user.click(await screen.findByRole("button", { name: "See changes" }));
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText(
        "The merge was published, but the proposal could not be discarded: offline",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.queryByText(
          "The merge was published, but the proposal could not be discarded: offline",
        ),
      ).not.toBeInTheDocument(),
    );
  });

  it("shows a failed proposal discard and retries the discard with Try again", async () => {
    const store = await seeded();
    await seedProposal(store);
    let attempts = 0;
    const discard = vi.fn(async (_args: Record<string, unknown>) => {
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
      return null;
    });
    h.mutations["changesets:discardChangeset"] = (args) => discard(args);
    const user = userEvent.setup();
    renderScreen(store);

    await user.click(await screen.findByRole("button", { name: "See changes" }));
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText(
        "The merge was published, but the proposal could not be discarded: offline",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/the proposal could not be discarded/)).not.toBeInTheDocument();
  });

  it("shows a failed proposal open and reopens it with Try again", async () => {
    const store = await seeded();
    await seedProposal(store);
    let attempts = 0;
    h.convexQueries["bodies:getBody"] = () => {
      attempts += 1;
      if (attempts === 1) throw new Error("network");
      return { rev: 3, content: doc("Loaded") };
    };
    const user = userEvent.setup();
    renderScreen(store);

    expect(await screen.findByText("network")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "See changes" })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("keeps an own file draft waiting for a click, publishes cleanly, opens review on overlap, and confirms discard", async () => {
    const store = await seeded();
    await store.applyBatch({
      upserts: [
        row("changesets", "cs-file", "user:m1", {
          status: "open",
          source: "file",
          name: "DOC-1 Runbook",
          updatedAt: 10,
        }),
        row("changesetOps", "op-file", "user:m1", {
          changesetId: "cs-file",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 3,
          createdAt: 10,
          patch: {
            contentJson: JSON.stringify(doc("Loaded from file")),
            baseContentJson: JSON.stringify(doc("Loaded")),
          },
        }),
      ],
      deletes: [],
    });
    const discard = vi.fn(async () => null);
    h.mutations["changesets:discardChangeset"] = () => discard();
    h.convexQueries["bodies:getBody"] = () => ({ rev: 3, content: doc("Loaded") });
    const user = userEvent.setup();
    const { unmount } = renderScreen(store);

    expect(
      await screen.findByText("You have unpublished changes in this document"),
    ).toBeInTheDocument();
    expect(screen.getByText("Edited in a file.")).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /File draft/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(
      screen.getByText("Discard this draft? The Markdown file on your computer keeps your text."),
    ).toBeInTheDocument();
    expect(discard).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Your draft was published");

    unmount();
    saveBody.mockClear();
    discard.mockClear();
    vi.mocked(toast.success).mockClear();
    const overlapStore = await seeded();
    await overlapStore.applyBatch({
      upserts: [
        row("changesets", "cs-file-2", "user:m1", {
          status: "open",
          source: "file",
          name: "DOC-1 Runbook",
          updatedAt: 20,
        }),
        row("changesetOps", "op-file-2", "user:m1", {
          changesetId: "cs-file-2",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 3,
          createdAt: 20,
          patch: {
            contentJson: JSON.stringify(doc("Loaded from file 2")),
            baseContentJson: JSON.stringify(doc("Loaded")),
          },
        }),
      ],
      deletes: [],
    });
    h.convexQueries["bodies:getBody"] = () => ({ rev: 4, content: doc("Loaded by teammate") });
    renderScreen(overlapStore);
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    expect(await screen.findByRole("tab", { name: "File draft (1)" })).toBeInTheDocument();
    expect(saveBody).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /your draft/i }));
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Your draft was published");
    expect(toast.success).not.toHaveBeenCalledWith("Your offline edits were merged and published");
  });

  it("offers Copy text and Discard when an own draft's doc is archived", async () => {
    const store = await seeded();
    await store.applyBatch({
      upserts: [
        row("docs", "d1", TEAM_SCOPE, {
          number: 1,
          title: "Runbook",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
          archivedAt: 50,
        }),
        row("changesets", "cs-arch", "user:m1", {
          status: "open",
          source: "file",
          name: "DOC-1 Runbook",
          updatedAt: 10,
        }),
        row("changesetOps", "op-arch", "user:m1", {
          changesetId: "cs-arch",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 3,
          createdAt: 10,
          patch: { contentJson: JSON.stringify(doc("Archived draft text")) },
        }),
      ],
      deletes: [],
    });
    h.queries["docs:getDoc"] = { ...docView("write"), archivedAt: 50 };
    const discard = vi.fn(async () => null);
    h.mutations["changesets:discardChangeset"] = () => discard();
    const user = userEvent.setup();
    renderScreen(store);

    expect(await screen.findByText(/archived/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy text" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
  });
});

describe("DocsScreen: ghost links", () => {
  beforeEach(() => {
    h.queries["bodies:getBody"] = { rev: 3, content: ghostDoc };
  });
  const ghost = () => document.querySelector('[data-wiki-link="Ghost Title"]') as HTMLElement;

  const savedText = () =>
    JSON.stringify((saveBody.mock.calls[0]![0] as { content: unknown }).content);

  it("asks before creating the doc of a ghost, then links its key", async () => {
    renderScreen(await seeded());
    await editableBody();
    await waitFor(() => expect(ghost()).not.toBeNull());

    await userEvent.setup().click(ghost());

    // Nothing is written until the writer confirms the title and the place.
    expect(await screen.findByText("Create a new doc")).toBeInTheDocument();
    expect(createDoc).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Create and link" }));

    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(1));
    expect(createDoc.mock.calls[0]![0]).toMatchObject({
      scopeKey: TEAM_SCOPE,
      title: "Ghost Title",
    });
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    expect(savedText()).toContain("DOC-9");
    expect(savedText()).not.toContain("ghost");
  });

  it("retries a lost response with the same operation and doc ids", async () => {
    createDoc.mockRejectedValueOnce(new Error("network"));
    renderScreen(await seeded());
    await editableBody();
    await waitFor(() => expect(ghost()).not.toBeNull());
    const user = userEvent.setup();

    await user.click(ghost());
    await user.click(await screen.findByRole("button", { name: "Create and link" }));
    await user.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(2));
    const [first, second] = createDoc.mock.calls.map((call) => call[0] as Record<string, unknown>);
    expect(second!.operationId).toBe(first!.operationId);
    expect(second!.docId).toBe(first!.docId);
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    expect(savedText()).toContain("DOC-9");
  });

  it("links an existing doc of that title without creating one", async () => {
    const store = await seeded();
    await store.applyBatch({
      upserts: [
        row("docs", "d2", TEAM_SCOPE, {
          number: 2,
          title: "Ghost Title",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
      ],
      deletes: [],
    });
    renderScreen(store);
    await editableBody();
    await waitFor(() => expect(ghost()).not.toBeNull());

    await userEvent.setup().click(ghost());

    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    expect(createDoc).not.toHaveBeenCalled();
    expect(savedText()).toContain("DOC-2");
  });

  it("asks the writer to choose when several readable docs share the title", async () => {
    const store = await seeded();
    await store.applyBatch({
      upserts: [
        row("docs", "d2", TEAM_SCOPE, {
          number: 2,
          title: "Ghost Title",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d3", "ws", {
          number: 3,
          title: "Ghost Title",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
      ],
      deletes: [],
    });
    renderScreen(store);
    await editableBody();
    await waitFor(() => expect(ghost()).not.toBeNull());
    const user = userEvent.setup();

    await user.click(ghost());

    const list = await screen.findByRole("list", { name: "Docs with this title" });
    expect(saveBody).not.toHaveBeenCalled();
    await user.click(within(list).getByRole("button", { name: /Workspace · DOC-3/ }));

    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    expect(createDoc).not.toHaveBeenCalled();
    expect(savedText()).toContain("DOC-3");
  });

  it("leaves the ghost alone for a reader", async () => {
    h.queries["docs:getDoc"] = docView("view");
    renderScreen(await seeded());
    await body();
    await waitFor(() => expect(ghost()).not.toBeNull());

    await userEvent.setup().click(ghost());

    expect(createDoc).not.toHaveBeenCalled();
    expect(saveBody).not.toHaveBeenCalled();
    expect(ghost()).toHaveAttribute("data-kind", "ghost");
  });
});

describe("DocsScreen: the Scope chip", () => {
  const moveDoc = vi.fn();
  const publishDoc = vi.fn();
  beforeEach(() => {
    moveDoc.mockImplementation(async () => ({ rev: 4 }));
    publishDoc.mockImplementation(async () => ({ rev: 4, otEpoch: 1 }));
    h.mutations["docs:moveDoc"] = (args) => moveDoc(args);
    h.mutations["docs:publishDoc"] = (args) => publishDoc(args);
  });

  const scopeButton = (label: string) => screen.findByRole("button", { name: `Scope: ${label}` });

  it("moves a team doc to the workspace through moveDoc, with no question", async () => {
    const user = userEvent.setup();
    renderScreen(await seeded());
    await user.click(await scopeButton(team.name));
    await user.click(await screen.findByRole("menuitemradio", { name: /Workspace/ }));
    await waitFor(() => expect(moveDoc).toHaveBeenCalledTimes(1));
    expect(moveDoc).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1", docId: "d1", toScopeKey: "ws" }),
    );
    expect(publishDoc).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("lists the workspace and the member's team, never Private", async () => {
    const user = userEvent.setup();
    renderScreen(await seeded());
    await user.click(await scopeButton(team.name));
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Workspace"),
      expect.stringContaining(team.name),
    ]);
    expect(moveDoc).not.toHaveBeenCalled();
  });

  it("publishes a private draft through publishDoc, only after the confirmation", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [], "user:m1");
    await store.applyBatch({
      upserts: [
        row("teams", TEAM_ID, "ws", { key: team.key, name: team.name }),
        row("docs", "d1", "user:m1", {
          number: 1,
          title: "Runbook",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
      ],
      deletes: [],
    });
    h.queries["docs:getDoc"] = { ...docView("write"), scopeKey: "user:m1" };
    h.convexQueries["docs:getDoc"] = () => ({ ...docView("write"), scopeKey: "user:m1" });
    const user = userEvent.setup();
    renderScreen(store);
    expect(await screen.findByText("Private draft")).toBeInTheDocument();
    expect(screen.getByText(/Publish it from the Scope menu when ready/)).toBeInTheDocument();
    await user.click(await scopeButton("Private"));
    await user.click(await screen.findByRole("menuitemradio", { name: new RegExp(team.name) }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(`Publish to ${team.name}?`)).toBeInTheDocument();
    expect(publishDoc).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(publishDoc).toHaveBeenCalledTimes(1));
    expect(publishDoc).toHaveBeenCalledWith(
      expect.objectContaining({ docId: "d1", toScopeKey: TEAM_SCOPE }),
    );
    expect(moveDoc).not.toHaveBeenCalled();

    const undoPublish = vi.spyOn(convexClient, "mutation");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(`Published to ${team.name}`, expect.anything()),
    );
    const [, options] = vi.mocked(toast.success).mock.calls.at(-1)!;
    (options!.action as unknown as { onClick(): void }).onClick();
    await waitFor(() => expect(undoPublish).toHaveBeenCalledTimes(1));
    expect(getFunctionName(undoPublish.mock.calls[0]![0])).toBe("docs:undoPublish");
    expect(undoPublish.mock.calls[0]![1]).toMatchObject({ workspaceId: "w1", docId: "d1" });
    undoPublish.mockRestore();
  });

  it("keeps Undo publish in the document options while the server allows it", async () => {
    h.queries["docs:getPublishUndo"] = { until: Date.now() + 60_000 };
    const user = userEvent.setup();
    renderScreen(await seeded());
    await user.click(await screen.findByRole("button", { name: "Document options" }));
    expect(await screen.findByRole("menuitem", { name: /^Undo publish/ })).toBeInTheDocument();
  });

  it("has no Undo publish once the server refuses it", async () => {
    h.queries["docs:getPublishUndo"] = null;
    const user = userEvent.setup();
    renderScreen(await seeded());
    await user.click(await screen.findByRole("button", { name: "Document options" }));
    await screen.findByRole("menuitem", { name: "Delete document" });
    expect(screen.queryByRole("menuitem", { name: /^Undo publish/ })).not.toBeInTheDocument();
  });

  it("leaves the chip read-only for a reader", async () => {
    h.queries["docs:getDoc"] = docView("view");
    h.convexQueries["docs:getDoc"] = () => docView("view");
    renderScreen(await seeded());
    await screen.findByLabelText(`Scope: ${team.name}`);
    expect(screen.queryByRole("button", { name: /^Scope:/ })).not.toBeInTheDocument();
  });
});

describe("DocsScreen: sharing and permissions", () => {
  it("grants another team view or edit access from the Share panel", async () => {
    const grant = vi.fn(async (_args: Record<string, unknown>) => ({}));
    h.mutations["docGrants:grantToTeam"] = grant;
    renderScreen(await seeded());
    await editableBody();

    await userEvent.setup().click(await screen.findByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog", { name: "Share doc" });
    expect(dialog).toHaveTextContent("Not shared with any other team.");
    // AC14: the popover tells who can see the doc, from the replica's roster and the grant list.
    expect(within(dialog).getByRole("region", { name: "Who can see this" })).toHaveTextContent(
      /Members of CORE \(\d+\) · admins can read/,
    );
    // The source team is not a candidate; the other one is preselected.
    expect(screen.getByRole("button", { name: "Team: Ops" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /^Access:/ }));
    await userEvent.setup().click(await screen.findByRole("menuitemradio", { name: /Edit/ }));
    await userEvent.setup().click(screen.getByRole("button", { name: "Grant" }));

    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    expect(grant.mock.calls[0]![0]).toMatchObject({
      docId: "d1",
      granteeTeamId: "0190a000-0000-7000-8000-000000000002",
      role: "edit",
    });
  });

  it("gives a view-only reader a read-only body, title and no Share button", async () => {
    h.queries["docs:getDoc"] = docView("view");
    renderScreen(await seeded());

    const editor = await body();
    await waitFor(() => expect(editor).toHaveTextContent("Loaded"));
    expect(editor).toHaveAttribute("contenteditable", "false");
    expect(screen.getByRole("textbox", { name: "Doc title" })).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    expect(screen.getByText("You can read this doc, not edit it.")).toBeInTheDocument();
  });
});

describe("DocsScreen: live editing labels", () => {
  it("shows the revision and sync badges and Solo while nobody else is editing", async () => {
    renderScreen(await seeded());
    await editableBody();

    expect(await screen.findByText("r3")).toBeInTheDocument();
    expect(screen.getAllByText("Online").length).toBeGreaterThan(0);
    expect(screen.getByText("Solo")).toBeInTheDocument();
  });

  it("shows the live OT badge and how many are editing once the session is active", async () => {
    h.collab.active = true;
    h.collab.presence = { members: ["m1", "m2"], sessions: 2 };
    renderScreen(await seeded());
    await editableBody();

    expect(await screen.findByText("HOT · Convex OT · 2 editing")).toBeInTheDocument();
    expect(screen.getByText("2 editing · live")).toBeInTheDocument();
    expect(screen.getByTitle("Sync")).not.toHaveTextContent("Online");
  });
});

describe("DocsScreen: tags, people and web links (AC7, AC8)", () => {
  const emptyBody = { type: "doc", content: [{ type: "paragraph" }] };
  const docRow = (id: string, number: number, scope: string, title: string, extra = {}) =>
    row("docs", id, scope, {
      number,
      title,
      status: "published",
      ownerMemberId: "m1",
      tags: [],
      ...extra,
    });

  async function seededMenus() {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [], "user:m1");
    await store.applyBatch({
      upserts: [
        row("teams", TEAM_ID, "ws", { key: team.key, name: team.name }),
        row("members", "m1", "ws", { displayName: "Ana Ruiz", status: "active", role: "admin" }),
        row("members", "m2", "ws", { displayName: "Ana Gone", status: "removed" }),
        row("members", "m3", "ws", { displayName: "Ana Paused", status: "suspended" }),
        docRow("d1", 1, TEAM_SCOPE, "Runbook", { tags: ["Launch"] }),
        docRow("d2", 2, TEAM_SCOPE, "Launch checklist", { tags: ["launch", "infra"] }),
        docRow("d3", 3, "user:m1", "Private notes", { status: "draft", tags: ["mine"] }),
        docRow("d4", 4, TEAM_SCOPE, "Retired", { tags: ["retired"], archivedAt: 9 }),
        // A team the member has not joined: its rows never reach the replica's warm scopes.
        docRow("d5", 5, "team:0190a000-0000-7000-8000-000000000002", "Ops secrets", {
          tags: ["secret"],
        }),
      ],
      deletes: [],
    });
    return store;
  }

  const typeInto = async (keys: string) => {
    const user = userEvent.setup();
    await user.click(await editableBody());
    await user.keyboard(keys);
    return user;
  };

  it("offers only members the replica holds as active, and inserts the stable link", async () => {
    h.queries["bodies:getBody"] = { rev: 3, content: emptyBody };
    renderScreen(await seededMenus());

    const user = await typeInto("@Ana");

    const option = await screen.findByRole("option", { name: /Ana Ruiz/ });
    const list = option.closest('[role="listbox"]') as HTMLElement;
    expect(within(list).queryByRole("option", { name: /Ana (Gone|Paused)/ })).toBeNull();
    expect(list.textContent).not.toMatch(/Gone|Paused|@\w+\.(com|dev)/);

    await user.click(option);
    const link = await waitFor(() => {
      const found = await_editor().querySelector('a[href*="mention.rumik.invalid"]');
      expect(found).not.toBeNull();
      return found as HTMLAnchorElement;
    });
    // The stored text is neutral; the name is painted at view time (c1c546f).
    expect(link.textContent).toBe("@member");
    expect(link.getAttribute("href")).toContain("/v1/member/m1");
  });

  it("suggests tags only from docs the viewer can read, never archived or unjoined ones", async () => {
    h.queries["bodies:getBody"] = { rev: 3, content: emptyBody };
    renderScreen(await seededMenus());

    const user = await typeInto("#");
    await user.keyboard("l");
    const launch = await screen.findByRole("option", { name: /#launch/i });
    const list = launch.closest('[role="listbox"]') as HTMLElement;
    expect(list.textContent).not.toMatch(/secret|retired/i);

    await user.keyboard("{Backspace}se");
    const fresh = await screen.findByRole("option", { name: /New tag “se”/ });
    expect(fresh.closest('[role="listbox"]')!.textContent).not.toMatch(/#secret/);
  });

  it("names the external URL action Web link and inserts a validated link", async () => {
    h.queries["bodies:getBody"] = { rev: 3, content: emptyBody };
    renderScreen(await seededMenus());

    const user = await typeInto("/link");

    const web = await screen.findByRole("option", { name: /Web link/ });
    expect(screen.getByRole("option", { name: /Link to document/ })).toBeInTheDocument();
    await user.click(web);
    const address = await screen.findByLabelText("Address");
    await user.type(address, "javascript:alert(1){Enter}");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Only http, https and mailto/);
    await user.clear(address);
    await user.type(address, "example.com");
    await user.type(screen.getByLabelText("Text"), "Example{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await_editor().querySelector('a[href="https://example.com"]')?.textContent).toBe(
      "Example",
    );
  });

  it("filters the Knowledge bank by a clicked tag over readable docs, then clears", async () => {
    const store = await seededMenus();
    function Harness() {
      const [tab, setTab] = useState<"editor" | "table">("editor");
      nav.state.go = (next) => setTab(next.tab);
      return (
        <DocsScreen
          slug="acme"
          workspaceId="w1"
          teamKey="CORE"
          teamId={TEAM_ID}
          search={{ doc: "d1", tab }}
        />
      );
    }
    renderInSync(<Harness />, store);
    await editableBody();

    act(() => nav.state.onTagFilter?.({ tag: "launch", docId: "d1" }));

    const table = await screen.findByRole("table");
    expect(screen.getByRole("status")).toHaveTextContent("Docs tagged #launch");
    expect(within(table).getByText("Runbook")).toBeInTheDocument();
    expect(within(table).getByText("Launch checklist")).toBeInTheDocument();
    for (const hidden of ["Private notes", "Retired", "Ops secrets"]) {
      expect(within(table).queryByText(hidden)).not.toBeInTheDocument();
    }

    await userEvent.setup().click(screen.getByRole("button", { name: "Clear filter" }));
    expect(within(await screen.findByRole("table")).getByText("Private notes")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("DocsScreen: solo block moves and editor wiring", () => {
  const planner = () => h.editor.props!.blockMovePlanner!;
  // The editor reports its port once the body is loaded: the gate is closed until then.
  const readyPlanner = async () => {
    await editableBody();
    await waitFor(() => expect(planner().availability().enabled).toBe(true));
    return planner();
  };
  const refusal = (reason: string) => ({ enabled: false, reason });

  it("gives the editor a planner and tells the collab layer the live doc is the server's answer", async () => {
    renderScreen(await seeded());
    await editableBody();

    expect(h.editor.props?.blockMovePlanner).toBeDefined();
    expect(h.collab.options).toMatchObject({ otSessionKnown: true, otSessionEpoch: undefined });
    expect(h.collab.options?.enabled).toBe(true);
    expect(typeof h.editor.props?.menus.onTagClick).toBe("function");
  });

  it("hands the collab layer the app's real Convex client as the socket to read", async () => {
    renderScreen(await seeded());
    await editableBody();

    expect(h.collab.options?.connection).toBe(convexClient);
  });

  it("opens only for a solo, online writer, and asks again at every gesture", async () => {
    renderScreen(await seeded());
    const gate = await readyPlanner();

    // The collab layer closes (a second editor arrives): the same planner answers differently,
    // without a render in between.
    h.collab.solo = false;
    expect(gate.availability()).toEqual(refusal("collaboration-unproven"));
    h.collab.solo = true;
    expect(gate.availability()).toEqual({ enabled: true });
  });

  it("stays closed while the server reports a live session", async () => {
    h.queries["docs:getDoc"] = { ...docView("write"), otSession: { epoch: 3 } };
    renderScreen(await seeded());
    await editableBody();

    expect(h.collab.options).toMatchObject({ otSessionKnown: true, otSessionEpoch: 3 });
    expect(planner().availability()).toEqual(refusal("collaboration-unproven"));
  });

  it("passes serverOversized to DocsPageEditor and shows the oversized alert when otSession.oversized is true", async () => {
    h.queries["docs:getDoc"] = {
      ...docView("write"),
      otSession: { epoch: 3, baseBodyRev: 1, activeUntil: Date.now() + 60_000, oversized: true },
    };
    renderScreen(await seeded());
    await editableBody();

    expect(h.editor.props?.serverOversized).toBe(true);
    expect(
      screen.getByText(
        "This document is over its size limit. Recent changes are visible here but not saved yet. Make it smaller to save them.",
      ),
    ).toBeInTheDocument();
  });

  it("stays closed for a reader", async () => {
    h.queries["docs:getDoc"] = docView("view");
    renderScreen(await seeded());
    await body();

    await waitFor(() => expect(h.editor.props?.blockMovePlanner).toBeDefined());
    expect(h.collab.options?.enabled).toBe(false);
    await waitFor(() => expect(planner().availability().enabled).toBe(false));
    expect(planner().availability()).toEqual(refusal("read-only"));
  });

  it("never knows the session of a replica copy, and stays closed offline", async () => {
    const store = await seeded();
    h.online = false;
    h.queries["docs:getDoc"] = undefined;
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: TEAM_SCOPE,
      baseBodyRev: 3,
      baseContent: doc("Loaded"),
      draftContent: doc("Saved offline"),
      updatedAt: 1,
    });
    renderScreen(store);
    await editableBody();

    expect(h.collab.options).toMatchObject({ otSessionKnown: false, enabled: false });
    await waitFor(() => expect(planner().availability().enabled).toBe(false));
  });

  it("closes when the tab goes offline", async () => {
    renderScreen(await seeded());
    const gate = await readyPlanner();

    await setOnline(false);

    // The collab layer closes with `enabled`; whichever gate answers first, the move is refused.
    await waitFor(() => expect(gate.availability().enabled).toBe(false));
  });
});

describe("DocsScreen: tag filter over unopened docs (AC7)", () => {
  const docRow = (id: string, number: number, scope: string, title: string, extra = {}) =>
    row("docs", id, scope, {
      number,
      title,
      status: "published",
      ownerMemberId: "m1",
      tags: [],
      ...extra,
    });

  it("matches a tag written only in the text of readable docs that were never opened", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [], "user:m1");
    await store.applyBatch({
      upserts: [
        row("teams", TEAM_ID, "ws", { key: team.key, name: team.name }),
        // `inlineTags` is what the server projected from each saved body (5f52606).
        docRow("d1", 1, TEAM_SCOPE, "Runbook"),
        docRow("d2", 2, TEAM_SCOPE, "Launch plan", { inlineTags: ["Roadmap"] }),
        docRow("d3", 3, TEAM_SCOPE, "Retired plan", { inlineTags: ["roadmap"], archivedAt: 9 }),
        docRow("d4", 4, TEAM_SCOPE, "Unrelated", { inlineTags: ["other"] }),
        // A team the member has not joined: its rows never reach the replica.
        docRow("d5", 5, "team:0190a000-0000-7000-8000-000000000002", "Ops roadmap", {
          inlineTags: ["roadmap"],
        }),
      ],
      deletes: [],
    });
    function Harness() {
      const [tab, setTab] = useState<"editor" | "table">("editor");
      nav.state.go = (next) => setTab(next.tab);
      return (
        <DocsScreen
          slug="acme"
          workspaceId="w1"
          teamKey="CORE"
          teamId={TEAM_ID}
          search={{ doc: "d1", tab }}
        />
      );
    }
    renderInSync(<Harness />, store);
    await editableBody();

    // The click the editor makes on `#roadmap`, as the screen's menus hand it to the view.
    act(() => h.editor.props!.menus.onTagClick("roadmap", { tag: "roadmap", from: 1, to: 9 }));

    const table = await screen.findByRole("table");
    expect(screen.getByRole("status")).toHaveTextContent("Docs tagged #roadmap");
    expect(within(table).getByText("Runbook")).toBeInTheDocument();
    expect(within(table).getByText("Launch plan")).toBeInTheDocument();
    for (const hidden of ["Retired plan", "Unrelated", "Ops roadmap"]) {
      expect(within(table).queryByText(hidden)).not.toBeInTheDocument();
    }
  });
});

describe("DocsScreen: images", () => {
  const imageProps = () => h.editor.props!.images!;

  it("hands the editor the doc's signed URLs and no refusal while online", async () => {
    h.queries["attachments:resolveUrls"] = { expiresAt: 1, urls: { a1: "https://f.test/a1" } };
    renderScreen(await seeded());
    await editableBody();
    expect(imageProps().urls).toEqual({ a1: "https://f.test/a1" });
    expect(imageProps().unavailable).toBeNull();
  });

  it("refuses an image offline with the reason", async () => {
    renderScreen(await seeded());
    await editableBody();
    await setOnline(false);
    await waitFor(() =>
      expect(imageProps().unavailable).toBe("You're offline. Images need a connection."),
    );
  });

  it("uploads against the doc itself: its id as the root and no team", async () => {
    const generate = vi.fn(async () => ({ uploadUrl: "https://up.test/u", attachmentId: "att-1" }));
    h.mutations["attachments:generateUploadUrl"] = generate;
    const action = vi.fn(async (..._args: unknown[]) => ({
      attachmentId: "att-7",
      contentType: "image/png",
      size: 4,
    }));
    Object.assign(convexClient, { action });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ storageId: "s1" }), { status: 200 })),
    );
    try {
      renderScreen(await seeded());
      await editableBody();
      const file = new File([new Uint8Array(4)], "shot.png", { type: "image/png" });
      await expect(imageProps().upload(file)).resolves.toBe("att-7");
      const target = { workspaceId: "w1", rootKind: "doc", rootId: "d1" };
      expect(generate).toHaveBeenCalledWith({
        ...target,
        size: 4,
        contentType: "image/png",
        sha256: expect.any(String),
        fileName: "shot.png",
      });
      expect(action.mock.calls[0]![1]).toEqual({
        ...target,
        attachmentId: "att-1",
        storageId: "s1",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("gives a view-only reader a read-only body: no attach button", async () => {
    h.queries["docs:getDoc"] = docView("view");
    h.convexQueries["docs:getDoc"] = () => docView("view");
    renderScreen(await seeded());
    await body();
    expect(screen.queryByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  });
});

// The dialog of another test may still hold the page inert: look the editor up by its label.
function await_editor() {
  return document.querySelector<HTMLElement>('[aria-label="Doc body"]')!;
}

describe("DocsScreen: tags show before the server answers", () => {
  it("shows an added tag while the write is in flight, and takes it back when refused", async () => {
    let refuse: (error: Error) => void = () => {};
    const updateDoc = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    h.mutations["docs:updateDoc"] = updateDoc;
    const user = userEvent.setup();
    renderScreen(await seeded());

    await user.click(await screen.findByRole("button", { name: "Add tag" }));
    await user.type(screen.getByRole("textbox", { name: "New tag" }), "Launch{Enter}");

    expect(screen.getByRole("button", { name: "Remove tag launch" })).toBeInTheDocument();
    await waitFor(() =>
      expect(updateDoc).toHaveBeenCalledWith(
        expect.objectContaining({ patch: { tags: ["launch"] } }),
      ),
    );

    await act(async () => refuse(new Error("refused")));

    expect(screen.queryByRole("button", { name: "Remove tag launch" })).not.toBeInTheDocument();
    expect(toast.error).toHaveBeenCalled();
  });

  it("keeps a saved tag, and builds on it, while the doc is behind the saved revision", async () => {
    // The server saved at revision 2; the doc on screen is still at revision 1.
    const updateDoc = vi.fn(async () => ({ rev: 2 }));
    h.mutations["docs:updateDoc"] = updateDoc;
    const user = userEvent.setup();
    renderScreen(await seeded());

    await user.click(await screen.findByRole("button", { name: "Add tag" }));
    await user.type(screen.getByRole("textbox", { name: "New tag" }), "launch{Enter}");
    await waitFor(() => expect(updateDoc).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Remove tag launch" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add tag" }));
    await user.type(screen.getByRole("textbox", { name: "New tag" }), "infra{Enter}");

    await waitFor(() =>
      expect(updateDoc).toHaveBeenLastCalledWith(
        expect.objectContaining({ patch: { tags: ["launch", "infra"] } }),
      ),
    );
    expect(screen.getByRole("button", { name: "Remove tag launch" })).toBeInTheDocument();
  });
});

describe("DocsScreen: Used in", () => {
  it("lists issues that use the document as spec or attachment, excludes archived and names statuses", async () => {
    renderScreen(await seededUsedIn());
    const inspector = within(
      await screen.findByRole("complementary", { name: "Inspector", hidden: true }),
    );
    await waitFor(() =>
      expect(inspector.getByRole("heading", { name: "Used in 2" })).toBeInTheDocument(),
    );
    expect(inspector.getByRole("img", { name: "Todo" })).toBeInTheDocument();
    expect(inspector.getByRole("img", { name: "In Progress" })).toBeInTheDocument();
    const specRow = inspector.getByRole("button", {
      name: "Open NIW-11: Tiered sync: HOT, WARM and COLD",
    });
    expect(specRow).toHaveTextContent("Spec");
    const attachmentRow = inspector.getByRole("button", { name: "Open NIW-12: Delta pull cursor" });
    expect(attachmentRow).not.toHaveTextContent("Spec");
    expect(inspector.queryByRole("button", { name: /Archived issue/ })).toBeNull();
    expect(inspector.queryByRole("button", { name: /Does not use it/ })).toBeNull();
  });

  it("shows the spec issue as Linked ticket even when an attachment sorts before it", async () => {
    renderScreen(
      await seededLinks([
        issueRow("i1", 11, { title: "Attachment issue", docIds: ["d1"] }),
        issueRow("i2", 12, { title: "Spec issue", specDocId: "d1" }),
      ]),
    );
    const properties = within(await screen.findByRole("group", { name: "Properties" }));
    const badge = await waitFor(() =>
      properties.getByRole("button", { name: "Open NIW-12: Spec issue" }),
    );
    expect(properties.queryByRole("button", { name: /Open NIW-11/ })).toBeNull();
    fireEvent.click(badge);
    expect(routerNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/w/$slug/team/$teamKey/issues",
        params: { slug: "acme", teamKey: "CORE" },
        search: { layout: "board", peek: "NIW-12" },
      }),
    );
  });

  it("shows no Linked ticket when only attachments use the document", async () => {
    renderScreen(
      await seededLinks([issueRow("i1", 11, { title: "Attachment issue", docIds: ["d1"] })]),
    );
    const properties = within(await screen.findByRole("group", { name: "Properties" }));
    await waitFor(() => expect(properties.getByText("None")).toBeInTheDocument());
    expect(properties.queryByRole("button", { name: /Open NIW-/ })).toBeNull();
  });

  it("says no issue uses the document when none links it", async () => {
    const store = await seeded();
    await store.applyBatch({
      upserts: [issueRow("i4", 14, { title: "Does not use it" })],
      deletes: [],
    });
    renderScreen(store);
    const inspector = within(
      await screen.findByRole("complementary", { name: "Inspector", hidden: true }),
    );
    await waitFor(() =>
      expect(inspector.getByRole("heading", { name: "Used in 0" })).toBeInTheDocument(),
    );
    expect(inspector.getByText("No issue uses this document.")).toBeInTheDocument();
  });
});

describe("DocsScreen: the status shows before the server answers", () => {
  it("changes the chip and Properties while the write is in flight, and goes back when refused", async () => {
    let refuse: (error: Error) => void = () => {};
    const updateDoc = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    h.mutations["docs:updateDoc"] = updateDoc;
    const user = userEvent.setup();
    renderScreen(await seeded());

    await user.click(await screen.findByRole("button", { name: "Status: Draft" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Published" }));

    expect(screen.getByRole("button", { name: "Status: Published" })).toBeInTheDocument();
    const inspector = within(
      screen.getByRole("complementary", { name: "Inspector", hidden: true }),
    );
    expect(inspector.getByText("Published")).toBeInTheDocument();
    await waitFor(() =>
      expect(updateDoc).toHaveBeenCalledWith(
        expect.objectContaining({ patch: { status: "published" } }),
      ),
    );

    await act(async () => refuse(new Error("refused")));

    expect(screen.getByRole("button", { name: "Status: Draft" })).toBeInTheDocument();
    expect(inspector.getByText("Draft")).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalled();
  });
});

describe("DocsScreen: the Knowledge bank search", () => {
  it("finds a doc shared with the team by its key", async () => {
    const store = await seeded();
    await store.applyBatch({
      upserts: [
        row("docGrants", "g1", TEAM_SCOPE, {
          docId: "d9",
          sourceTeamId: "t-ops",
          granteeTeamId: TEAM_ID,
          role: "view",
          docNumber: 9,
          docTitle: "Ops policy",
          docStatus: "published",
        }),
      ],
      deletes: [],
    });
    const user = userEvent.setup();
    renderInSync(
      <DocsScreen
        slug="acme"
        workspaceId="w1"
        teamKey="CORE"
        teamId={TEAM_ID}
        search={{ doc: undefined, tab: "table" }}
      />,
      store,
    );
    const table = await screen.findByRole("table");
    expect(await within(table).findByText("Ops policy")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Search the knowledge bank"), "DOC-9");

    // The table may be swapped for its empty state while the query is typed: read it again.
    await waitFor(() => {
      const shown = within(screen.getByRole("table"));
      expect(shown.queryByText("Runbook")).toBeNull();
      expect(shown.getByText("Ops policy")).toBeInTheDocument();
    });
  });
});

describe("DocsScreen: the landing view with no doc open", () => {
  /** The panel's side of the commands: what the landing asked the explorer to do. */
  const asked: string[] = [];
  function Panel() {
    useCommandHandler("new-doc", () => asked.push("new-doc"));
    useCommandHandler("import-doc", () => asked.push("import-doc"));
    useCommandHandler("open-command-menu", () => asked.push("open-command-menu"));
    return null;
  }
  const screenWith = (teamScope: boolean) => (
    <DocsScreen
      slug="acme"
      workspaceId="w1"
      {...(teamScope ? { teamKey: "CORE", teamId: TEAM_ID } : {})}
      search={{ doc: undefined, tab: "editor" }}
    />
  );
  const renderLanding = (store: MemoryLocalStore, teamScope = true) =>
    renderInSync(
      <CommandRegistryProvider>
        <Panel />
        {screenWith(teamScope)}
      </CommandRegistryProvider>,
      store,
    );
  const recentList = () => screen.getByRole("list", { name: "Pick up where you left off" });

  beforeEach(() => {
    asked.length = 0;
  });

  it("runs the explorer's own commands, opens a recent doc and the table", async () => {
    const go = vi.fn();
    nav.state.go = go;
    const user = userEvent.setup();
    renderLanding(await seeded());

    await user.click(await screen.findByRole("button", { name: "New doc" }));
    await user.click(screen.getByRole("button", { name: "Import Markdown" }));
    await user.click(screen.getByRole("button", { name: "Search docs" }));
    expect(asked).toEqual(["new-doc", "import-doc", "open-command-menu"]);

    const card = within(recentList()).getByRole("button", { name: /Runbook/ });
    expect(card).toHaveTextContent("Core");
    await user.click(card);
    expect(go).toHaveBeenLastCalledWith({ doc: "d1", tab: "editor" });
    await user.click(screen.getByRole("button", { name: "All docs" }));
    expect(go).toHaveBeenLastCalledWith({ tab: "table" });
    nav.state.go = null;
  });

  it("asks for nothing later when no explorer is there to answer", async () => {
    const tree = (withPanel: boolean) => (
      <CommandRegistryProvider>
        {withPanel ? <Panel /> : null}
        {screenWith(true)}
      </CommandRegistryProvider>
    );
    let mountPanel = () => {};
    function Harness() {
      const [withPanel, setWithPanel] = useState(false);
      mountPanel = () => setWithPanel(true);
      return tree(withPanel);
    }
    const user = userEvent.setup();
    renderInSync(<Harness />, await seeded());

    await user.click(await screen.findByRole("button", { name: "New doc" }));
    await user.click(screen.getByRole("button", { name: "Import Markdown" }));
    await user.click(screen.getByRole("button", { name: "Search docs" }));
    act(() => mountPanel());

    expect(asked).toEqual([]);
  });

  it("says where the new doc is filed: the team on team docs, private otherwise", async () => {
    const { unmount } = renderLanding(await seeded());
    expect(await screen.findByRole("button", { name: "New doc" })).toHaveAccessibleDescription(
      "starts in Core",
    );
    unmount();

    renderLanding(await seeded(), false);
    expect(await screen.findByRole("button", { name: "New doc" })).toHaveAccessibleDescription(
      "starts private",
    );
  });

  it("names no target while the team in the address has no id, so none is guessed", async () => {
    renderInSync(
      <CommandRegistryProvider>
        <DocsScreen
          slug="acme"
          workspaceId="w1"
          teamKey="CORE"
          search={{ doc: undefined, tab: "editor" }}
        />
      </CommandRegistryProvider>,
      await seeded(),
    );
    const create = await screen.findByRole("button", { name: "New doc" });
    expect(create).not.toHaveAccessibleDescription();
    expect(screen.queryByText(/^starts /)).toBeNull();
  });

  it("moves its relative times once a minute while it stays open", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      const store = await seeded();
      await store.applyBatch({
        upserts: [
          row("docs", "d1", TEAM_SCOPE, {
            number: 1,
            title: "Runbook",
            status: "draft",
            ownerMemberId: "m1",
            tags: [],
            updatedAt: Date.now(),
          }),
        ],
        deletes: [],
      });
      renderLanding(store);
      expect(await screen.findByText("Edited just now")).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText("Edited 1 min ago")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists what others published, with their name", async () => {
    const store = await seeded();
    await store.applyBatch({
      upserts: [
        row("members", "m2", "ws", { displayName: "Lina Mora" }),
        ...["d2", "d3", "d4"].map((id, index) =>
          row("docs", id, TEAM_SCOPE, {
            number: index + 2,
            title: `Mine ${id}`,
            status: "draft",
            ownerMemberId: "m1",
            tags: [],
            updatedAt: Date.now(),
          }),
        ),
        row("docs", "d9", "ws", {
          number: 9,
          title: "Launch checklist",
          status: "published",
          ownerMemberId: "m2",
          tags: [],
          updatedAt: 1,
          publishedAt: Date.now(),
        }),
      ],
      deletes: [],
    });
    renderLanding(store);

    const theirs = await screen.findByRole("list", { name: "New from your team" });
    expect(within(theirs).getByRole("button", { name: /Launch checklist/ })).toBeInTheDocument();
    expect(await within(theirs).findByTitle("Lina Mora")).toHaveTextContent("LM");
  });

  it("invites the first doc only once every scope answered", async () => {
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", TEAM_SCOPE, "user:m1"] });
    await store.applyBatch({
      upserts: [row("teams", TEAM_ID, "ws", { key: team.key, name: team.name })],
      deletes: [],
      cursor: { scopeKey: "ws", seq: 1 },
    });
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "user:m1", seq: 0 } });
    const { emit } = renderLanding(store);

    expect(await screen.findByText("Loading docs…")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Write the first one." })).toBeNull();

    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: TEAM_SCOPE, seq: 1 } });
    await emit();
    expect(
      await screen.findByRole("heading", { name: "Write the first one." }),
    ).toBeInTheDocument();
    expect(screen.getByText(/New docs here are filed in Core\./)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /^Blank page/ }));
    expect(asked).toEqual(["new-doc"]);
  });

  it("disables New doc and Import offline", async () => {
    renderLanding(await seeded());
    await screen.findByRole("button", { name: "New doc" });
    await setOnline(false);
    expect(screen.getByRole("button", { name: "New doc" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import Markdown" })).toBeDisabled();
    expect(screen.getByText(/You are offline/)).toBeInTheDocument();
  });
});

describe("DocsScreen: the Welcome to Docs tour", () => {
  const KEY = "rumik.docs.tour.w1.m1";
  const tourContent = () => markdownToProsemirror(DOCS_TOUR_MARKDOWN).content;
  const createWithBody = vi.fn();
  const asked: string[] = [];
  function Panel() {
    useCommandHandler("new-doc", () => asked.push("new-doc"));
    return null;
  }
  const renderTour = (store: MemoryLocalStore, docId?: string) =>
    renderInSync(
      <CommandRegistryProvider>
        <Panel />
        <DocsScreen
          slug="acme"
          workspaceId="w1"
          teamKey="CORE"
          teamId={TEAM_ID}
          search={{ doc: docId, tab: "editor" }}
        />
      </CommandRegistryProvider>,
      store,
    );
  /** A workspace with no doc at all, every scope answered. */
  async function noDocs(complete = true) {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, []);
    await store.setAccessState({ accessVersion: 2, scopes: ["ws", TEAM_SCOPE, "user:m1"] });
    await store.applyBatch({
      upserts: [row("teams", TEAM_ID, "ws", { key: team.key, name: team.name })],
      deletes: [],
      ...(complete ? { cursor: { scopeKey: "user:m1", seq: 0 } } : {}),
    });
    return store;
  }
  const hero = () =>
    screen.findByRole("button", { name: /Start with a doc that shows you around/ });
  const boxes = async () => {
    const editor = await editableBody();
    return within(editor).getAllByRole("checkbox");
  };
  const progress = () => screen.getByText(/of 4$/, { selector: '[role="status"]' });
  const openTour = async () => {
    const answers = h.queries;
    answers["bodies:getBody"] = { rev: 1, content: tourContent() };
    localStorage.setItem(KEY, "d1");
    const view = renderTour(await seeded(), "d1");
    await boxes();
    return view;
  };

  beforeEach(() => {
    localStorage.clear();
    resetDocsTour();
    asked.length = 0;
    nav.state.go = null;
    createWithBody.mockReset().mockImplementation(async () => ({ docId: "d9", rev: 1 }));
    h.mutations["docs:createDocWithBody"] = (args) => createWithBody(args);
  });
  afterEach(() => {
    localStorage.clear();
    resetDocsTour();
    nav.state.go = null;
  });

  it("creates the tour in private drafts and opens it", async () => {
    const go = vi.fn();
    nav.state.go = go;
    const { engine } = renderTour(await noDocs());

    await userEvent.setup().click(await hero());
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    const [args] = createWithBody.mock.calls[0] as [Record<string, unknown>];
    expect(args).toMatchObject({
      workspaceId: "w1",
      scopeKey: "user:m1",
      title: "Welcome to Docs",
      content: tourContent(),
    });
    expect(go).toHaveBeenCalledWith({ doc: args.docId, tab: "editor" });
    expect(engine.syncOnce).toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBe(args.docId);
  });

  it("makes one doc from a double press", async () => {
    createWithBody.mockImplementation(() => new Promise(() => undefined));
    renderTour(await noDocs());
    const button = await hero();
    await userEvent.setup().dblClick(button);
    expect(createWithBody).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
  });

  it("does not pull back a member who left for the table while the doc was made", async () => {
    const go = vi.fn();
    nav.state.go = go;
    let answer: () => void = () => undefined;
    createWithBody.mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve({ docId: "d9", rev: 1 }))),
    );
    let leave: () => void = () => undefined;
    function Screen() {
      const [tab, setTab] = useState<"editor" | "table">("editor");
      leave = () => setTab("table");
      return (
        <DocsScreen
          slug="acme"
          workspaceId="w1"
          teamKey="CORE"
          teamId={TEAM_ID}
          search={{ doc: undefined, tab }}
        />
      );
    }
    const { engine } = renderInSync(
      <CommandRegistryProvider>
        <Screen />
      </CommandRegistryProvider>,
      await noDocs(),
    );
    await userEvent.setup().click(await hero());

    act(() => leave());
    await act(async () => answer());

    await waitFor(() => expect(engine.syncOnce).toHaveBeenCalled());
    await act(async () => {});
    expect(go).not.toHaveBeenCalled();
    const [args] = createWithBody.mock.calls[0] as [Record<string, unknown>];
    expect(localStorage.getItem(KEY)).toBe(args.docId);
  });

  it("replays the same write on a retry after an error", async () => {
    createWithBody.mockRejectedValueOnce(new Error("The connection dropped."));
    renderTour(await noDocs());
    const user = userEvent.setup();
    await user.click(await hero());
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await user.click(await hero());
    await waitFor(() => expect(createWithBody).toHaveBeenCalledTimes(2));
    const [[first], [second]] = createWithBody.mock.calls as [
      [Record<string, unknown>],
      [Record<string, unknown>],
    ];
    expect(second).toEqual(first);
  });

  it("cannot start offline", async () => {
    renderTour(await noDocs());
    const button = await hero();
    await setOnline(false);
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/You are offline/);
    await userEvent.setup().click(button);
    expect(createWithBody).not.toHaveBeenCalled();
  });

  it("counts the ticked boxes above the tour doc", async () => {
    await openTour();
    expect(progress()).toHaveTextContent("0 of 4");
    const user = userEvent.setup();
    const [first, second] = await boxes();
    await user.click(first!);
    await user.click(second!);
    expect(progress()).toHaveTextContent("2 of 4");
  });

  it("hides for good on Skip", async () => {
    const view = await openTour();
    await userEvent.setup().click(screen.getByRole("button", { name: "Skip the tour" }));
    expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    view.unmount();
    renderTour(await seeded(), "d1");
    await boxes();
    expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
  });

  it("closes with Write your own at four of four", async () => {
    await openTour();
    const user = userEvent.setup();
    expect(screen.queryByText("That is all of Docs.")).toBeNull();
    for (const box of await boxes()) await user.click(box);
    expect(screen.getByText("That is all of Docs.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Write your own" }));
    expect(asked).toEqual(["new-doc"]);
    await user.click(screen.getByRole("button", { name: "Keep this doc" }));
    expect(screen.queryByText("That is all of Docs.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
  });

  it.each(["Skip the tour", "Keep this doc"])(
    "leaves the focus in the doc's text after %s",
    async (name) => {
      await openTour();
      const user = userEvent.setup();
      for (const box of await boxes()) await user.click(box);
      screen.getByRole("button", { name }).focus();
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
      expect(document.activeElement).toBe(await editableBody());
    },
  );

  it("shows no strip above another doc", async () => {
    localStorage.setItem(KEY, "d2");
    h.queries["bodies:getBody"] = { rev: 1, content: tourContent() };
    renderTour(await seeded(), "d1");
    await boxes();
    expect(screen.queryByRole("button", { name: "Skip the tour" })).toBeNull();
    expect(localStorage.getItem(KEY)).toBe("d2");
  });

  it("forgets a tour doc that is gone", async () => {
    localStorage.setItem(KEY, "d5");
    h.queries["docs:getDoc"] = null;
    renderTour(await noDocs(), "d5");
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it("does not forget the tour while the replica is still loading", async () => {
    localStorage.setItem(KEY, "d5");
    h.queries["docs:getDoc"] = null;
    const store = await noDocs(false);
    const { emit } = renderTour(store, "d5");
    await act(async () => {});
    await emit();
    expect(localStorage.getItem(KEY)).toBe("d5");
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "user:m1", seq: 0 } });
    await emit();
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });
});

describe("DocsScreen: render isolation", () => {
  const linkable = (data: Record<string, unknown>, rev: number) =>
    row(
      "issues",
      "i1",
      TEAM_SCOPE,
      { number: 3, teamId: TEAM_ID, title: "Elsewhere", statusId: "s1", ...data },
      rev,
    );
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));

  it("commits nothing when an unlinked issue changes, and shows one once it links", async () => {
    const store = await seeded();
    await store.applyBatch({ upserts: [linkable({}, 1)], deletes: [] });
    let commits = 0;
    const { emit } = renderInSync(
      <Profiler id="docs" onRender={() => (commits += 1)}>
        <DocsScreen
          slug="acme"
          workspaceId="w1"
          teamKey="CORE"
          teamId={TEAM_ID}
          search={{ doc: "d1", tab: "editor" }}
        />
      </Profiler>,
      store,
    );
    await editableBody();
    await settle();
    const pull = async (data: Record<string, unknown>, rev: number) => {
      await store.applyBatch({ upserts: [linkable(data, rev)], deletes: [] });
      await emit();
      await settle();
    };

    commits = 0;
    await pull({ title: "Elsewhere, renamed" }, 2);
    expect(commits).toBe(0);

    await pull({ specDocId: "d1" }, 3);
    expect(commits).toBeGreaterThan(0);
    expect(screen.getAllByText(/NIW-3/).length).toBeGreaterThan(0);
  });
});

describe("DocsScreen: Ctrl+K in the body beside the command menu", () => {
  const bodyWithText = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Welcome" }] }],
  };

  async function openWithFocus(selection: { from: number; to: number }) {
    h.queries["bodies:getBody"] = { rev: 3, content: bodyWithText };
    renderInSync(
      <>
        <WorkspaceCommandMenu
          slug="acme"
          workspaceId="w1"
          onCreateIssue={vi.fn()}
          onNewMenu={vi.fn()}
        />
        <DocsScreen
          slug="acme"
          workspaceId="w1"
          teamKey="CORE"
          teamId={TEAM_ID}
          search={{ doc: "d1", tab: "editor" }}
        />
      </>,
      await seeded(),
    );
    const element = await editableBody();
    await waitFor(() => expect(element).toHaveTextContent("Welcome"));
    // The editor's own instance, as TipTap hangs it on its element: jsdom has no real selection.
    const { editor } = element as unknown as { editor: Editor };
    act(() => {
      element.focus();
      editor.commands.setTextSelection(selection);
    });
    expect(element).toHaveFocus();
    await userEvent.setup().keyboard("{Control>}k{/Control}");
  }

  it("opens the editor's link dialog over selected text, not the command menu", async () => {
    await openWithFocus({ from: 1, to: 8 });
    expect(await screen.findByRole("dialog", { name: /link/i })).toBeInTheDocument();
    expect(document.querySelector("[data-command-menu]")).toBeNull();
  });

  it("opens the command menu from a caret in plain text", async () => {
    await openWithFocus({ from: 3, to: 3 });
    expect(await screen.findByRole("dialog")).toHaveAttribute("data-command-menu");
  });
});

describe("DocsScreen: delete and Undo", () => {
  const goDocs = vi.fn();
  const deleteDoc = vi.fn();
  const restoreDoc = vi.fn();
  const TOAST = "“Runbook” moved to Trash";
  const TO_TRASH = { to: "/w/$slug/trash", params: { slug: "acme" } };

  beforeEach(() => {
    nav.state.go = goDocs;
    deleteDoc.mockImplementation(async () => ({}));
    restoreDoc.mockImplementation(async () => ({}));
    h.mutations["docs:deleteDoc"] = deleteDoc;
    h.mutations["docs:restoreDoc"] = restoreDoc;
    h.convexQueries["docGrants:listDocGrants"] = () => [];
  });
  afterEach(() => {
    nav.state.go = null;
  });

  const openOptions = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "Document options" }));
    return screen.findByRole("menuitem", { name: "Delete document" });
  };

  type ToastOptions = {
    action: { label: string; onClick(): void };
    cancel: { label: string; onClick(): void };
  };
  const removedToast = async () => {
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(TOAST, expect.anything()));
    const call = vi.mocked(toast.success).mock.calls.find(([message]) => message === TOAST)!;
    return call[1] as unknown as ToastOptions;
  };

  const expectDeleteOff = async (reason: string | RegExp) => {
    const item = await openOptions(userEvent.setup());
    await waitFor(() => expect(item).toHaveAttribute("aria-disabled", "true"));
    expect(item).toHaveAccessibleDescription(reason);
    expect(deleteDoc).not.toHaveBeenCalled();
  };

  it("deletes without asking, goes to the explorer, and Undo restores", async () => {
    const user = userEvent.setup();
    renderScreen(await seeded());

    await user.click(await openOptions(user));

    const options = await removedToast();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(deleteDoc).toHaveBeenCalledWith({
      workspaceId: "w1",
      operationId: expect.any(String),
      docId: "d1",
    });
    expect(goDocs).toHaveBeenCalledWith({ tab: "editor" });

    expect(options.action.label).toBe("Undo");
    options.action.onClick();

    await waitFor(() => expect(restoreDoc).toHaveBeenCalledTimes(1));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("offers the Trash from the toast", async () => {
    const user = userEvent.setup();
    renderScreen(await seeded());
    await user.click(await openOptions(user));

    const options = await removedToast();
    options.cancel.onClick();

    expect(options.cancel.label).toBe("Open Trash");
    expect(routerNavigate).toHaveBeenCalledWith(TO_TRASH);
  });

  it("says that a failed Undo left the doc in Trash", async () => {
    restoreDoc.mockRejectedValue(new Error("nope"));
    const user = userEvent.setup();
    renderScreen(await seeded());
    await user.click(await openOptions(user));

    (await removedToast()).action.onClick();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/^Could not restore “Runbook”:.*still in Trash\.$/),
        expect.anything(),
      ),
    );
  });

  it("asks first when other teams can read the doc", async () => {
    h.convexQueries["docGrants:listDocGrants"] = () => [{ teamId: "t2" }];
    const user = userEvent.setup();
    renderScreen(await seeded());

    await user.click(await openOptions(user));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Restoring it does not bring the sharing back.");
    expect(deleteDoc).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Move to Trash" }));

    await removedToast();
    expect(deleteDoc).toHaveBeenCalledTimes(1);
  });

  it("cannot delete offline", async () => {
    h.online = false;
    renderScreen(await seeded());

    await expectDeleteOff("Deleting a doc needs a connection.");
  });

  it("cannot delete a doc it may only read", async () => {
    h.queries["docs:getDoc"] = docView("view");
    renderScreen(await seeded());

    await expectDeleteOff("Only people with full access to this doc can delete it.");
  });

  it("refuses while this device holds an offline draft of the doc", async () => {
    // The reconnect merge cannot publish the draft, so it stays.
    saveBody.mockRejectedValue(new Error("Publish refused."));
    const store = await seeded();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: TEAM_SCOPE,
      baseBodyRev: 3,
      baseContent: doc("Loaded"),
      draftContent: doc("Saved offline"),
      updatedAt: 1,
    });
    renderScreen(store);

    await expectDeleteOff(/offline/i);
  });

  it("says a doc in Trash was moved there, and offers the Trash", async () => {
    h.queries["docs:getDoc"] = { ...docView("write"), archivedAt: 1, deletedAt: 1 };
    const user = userEvent.setup();
    renderScreen(await seeded());

    expect(
      await screen.findByText(
        "This doc was moved to Trash. Someone who can edit it can restore it from Trash.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Doc body" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Document options" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open Trash" }));

    expect(routerNavigate).toHaveBeenCalledWith(TO_TRASH);
  });
});
