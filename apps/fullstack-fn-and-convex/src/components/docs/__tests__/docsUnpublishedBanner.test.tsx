import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openProposal } from "@rumik/application/docs";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { clearUnpublishedReview, queueUnpublishedReview } from "@rumik/sync-react";
import {
  TEAM_ID,
  TEAM_SCOPE,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "../../issues/__tests__/replicaFixtures";

type Answers = Record<string, unknown>;

const h = vi.hoisted(() => ({
  online: true,
  queries: {} as Answers,
  convexQueries: {} as Record<string, (args: unknown) => unknown>,
  mutations: {} as Record<string, (args: Record<string, unknown>) => unknown>,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: "/w/acme/team/CORE/docs" }),
  useParams: () => ({ slug: "acme" }),
  useSearch: () => ({}),
}));
vi.mock("@/lib/docs/use-docs-navigate", () => ({ useDocsNavigate: () => vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const data = h.queries[getFunctionName(options.queryKey[1] as never)];
    return { data, isError: false, refetch: async () => ({ data, isError: false }) };
  },
}));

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
vi.mock("@rumik/sync-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/sync-react")>()),
  useDocCollab: () => ({
    active: false,
    presence: undefined,
    flush: async () => "clean" as const,
    hasUnsynced: () => false,
    canMoveSolo: () => true,
  }),
}));

import { DocsScreen } from "../docs-screen";

convexClient.query = async (ref: never, args: unknown) =>
  h.convexQueries[getFunctionName(ref)]?.(args);
convexClient.mutation = async (ref: never, args: unknown) => {
  const name = getFunctionName(ref);
  const handler = h.mutations[name];
  if (handler === undefined) throw new Error(`unexpected mutation ${name}`);
  return handler(args as Record<string, unknown>);
};

beforeAll(() => {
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

const docView = (access: "write" | "view" = "write") => ({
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

async function seeded(extraRows: ReturnType<typeof row>[] = []) {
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
      ...extraRows,
    ],
    deletes: [],
  });
  return store;
}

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

const saveBody = vi.fn();
const discardChangeset = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  clearUnpublishedReview();
  h.online = true;
  saveBody.mockImplementation(async () => ({ rev: 5 }));
  discardChangeset.mockImplementation(async () => null);
  h.queries = {
    "docs:getDoc": docView("write"),
    "bodies:getBody": { rev: 3, content: doc("Server body") },
    "docGrants:listDocGrants": [],
    "teams:listTeams": [{ teamId: TEAM_ID, name: "Core" }],
  };
  h.convexQueries = {
    "bodies:getBody": () => ({ rev: 3, content: doc("Server body") }),
    "docs:getDoc": () => docView("write"),
  };
  h.mutations = {
    "bodies:saveBody": (args) => saveBody(args),
    "changesets:discardChangeset": (args) => discardChangeset(args),
  };
});

afterEach(() => {
  clearUnpublishedReview();
});

describe("DocsScreen unpublished banner and review handoff", () => {
  it("keeps own draft and agent proposal separate when both exist on one doc, and keeps the agent proposal reachable", async () => {
    const user = userEvent.setup();
    const store = await seeded([
      row("changesets", "cs-file", "user:m1", {
        status: "open",
        source: "file",
        name: "DOC-1 Runbook",
        updatedAt: 500,
      }),
      row("changesetOps", "op-file", "user:m1", {
        changesetId: "cs-file",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: TEAM_SCOPE,
        baseRev: 3,
        createdAt: 500,
        patch: {
          contentJson: JSON.stringify(doc("My local file edit")),
          baseContentJson: JSON.stringify(doc("Server body")),
        },
      }),
      row("changesets", "cs-agent", "user:m1", {
        status: "open",
        source: "cli",
        name: "docs push: DOC-1 agent",
        updatedAt: 400,
      }),
      row("changesetOps", "op-agent", "user:m1", {
        changesetId: "cs-agent",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: TEAM_SCOPE,
        baseRev: 3,
        createdAt: 400,
        patch: {
          contentJson: JSON.stringify(doc("Agent proposed body")),
          baseContentJson: JSON.stringify(doc("Server body")),
        },
      }),
    ]);

    renderScreen(store);

    const banner = await screen.findByRole("region", { name: "Unpublished changes" });
    await waitFor(() => expect(screen.getByRole("tab", { name: /Agent Proposal/i })).toBeTruthy());

    expect(within(banner).getByText(/Edited in a file/i)).toBeInTheDocument();
    expect(within(banner).queryByText(/docs push: DOC-1 agent/i)).not.toBeInTheDocument();
    expect(
      within(banner).getByRole("button", { name: /Review agent proposal/i }),
    ).toBeInTheDocument();

    await user.click(within(banner).getByRole("button", { name: "See changes" }));
    expect(await screen.findByText("My local file edit")).toBeInTheDocument();
    expect(screen.queryByText("Agent proposed body")).not.toBeInTheDocument();
  });

  it("discards only the offline draft without rejecting an active agent proposal, and surfaces discard errors without Try again", async () => {
    const user = userEvent.setup();
    const store = await seeded([
      row("changesets", "cs-agent", "user:m1", {
        status: "open",
        source: "cli",
        name: "docs push: DOC-1 agent",
        updatedAt: 400,
      }),
      row("changesetOps", "op-agent", "user:m1", {
        changesetId: "cs-agent",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: TEAM_SCOPE,
        baseRev: 3,
        createdAt: 400,
        patch: {
          contentJson: JSON.stringify(doc("Agent proposed body")),
          baseContentJson: JSON.stringify(doc("Server body")),
        },
      }),
    ]);

    const { emit } = renderScreen(store);
    await waitFor(() => expect(screen.getByRole("tab", { name: /Agent Proposal/i })).toBeTruthy());

    await act(async () => {
      h.online = false;
      window.dispatchEvent(new Event("offline"));
      await store.putOfflineDraft({
        docId: "d1",
        scopeKey: TEAM_SCOPE,
        baseBodyRev: 3,
        baseContent: doc("Server body"),
        draftContent: doc("My offline draft"),
        updatedAt: 1_000,
      });
      emit();
    });

    const banner = await screen.findByRole("region", { name: "Unpublished changes" });
    await waitFor(() =>
      expect(
        within(banner).getByText(/stay on this device and merge when you reconnect/i),
      ).toBeInTheDocument(),
    );

    const realDelete = store.deleteOfflineDraft.bind(store);
    const deleteSpy = vi
      .spyOn(store, "deleteOfflineDraft")
      .mockRejectedValueOnce(new Error("Disk locked"));

    await user.click(within(banner).getByRole("button", { name: "Discard" }));
    await user.click(await within(banner).findByRole("button", { name: "Discard my draft" }));

    expect(await within(banner).findByRole("alert")).toHaveTextContent("Disk locked");
    expect(within(banner).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(discardChangeset).not.toHaveBeenCalled();
    expect(await store.getOfflineDraft("d1")).not.toBeNull();

    deleteSpy.mockImplementation(realDelete);
    await user.click(within(banner).getByRole("button", { name: "Discard my draft" }));
    await waitFor(async () => expect(await store.getOfflineDraft("d1")).toBeNull());
    expect(discardChangeset).not.toHaveBeenCalled();
  });

  it("does not re-create the offline draft from unsaved typed text in the mounted editor after discard", async () => {
    const user = userEvent.setup();
    h.online = false;
    const store = await seeded();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: TEAM_SCOPE,
      baseBodyRev: 3,
      baseContent: doc("Server body"),
      draftContent: doc("Initial offline draft"),
      updatedAt: 1_000,
    });

    const realPut = store.putOfflineDraft.bind(store);
    let releasePut: (() => void) | null = null;
    vi.spyOn(store, "putOfflineDraft").mockImplementation(async (draft) => {
      await new Promise<void>((resolve) => {
        releasePut = resolve;
      });
      await realPut(draft);
    });

    renderScreen(store);
    const editor = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(editor).toHaveTextContent("Initial offline draft"));
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));

    await user.click(editor);
    await user.keyboard(" + unsaved typing");
    await waitFor(() => expect(editor).toHaveTextContent("unsaved typing"));

    const banner = await screen.findByRole("region", { name: "Unpublished changes" });
    fireEvent.click(within(banner).getByRole("button", { name: "Discard" }));
    const confirmBtn = await within(banner).findByRole("button", { name: "Discard my draft" });
    fireEvent.blur(editor);
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(releasePut).not.toBeNull());
    await act(async () => {
      releasePut!();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(await within(banner).findByRole("alert")).toHaveTextContent(
      /changed after you asked to discard/i,
    );
    await user.click(within(banner).getByRole("button", { name: "Discard my draft" }));

    await waitFor(async () => expect(await store.getOfflineDraft("d1")).toBeNull());
    const nextEditor = await screen.findByRole("textbox", { name: "Doc body" });
    fireEvent.blur(nextEditor);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(await store.getOfflineDraft("d1")).toBeNull();
    expect(nextEditor).toHaveTextContent("Server body");
  });

  it("still saves offline text after a discard that failed", async () => {
    const user = userEvent.setup();
    h.online = false;
    const store = await seeded();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: TEAM_SCOPE,
      baseBodyRev: 3,
      baseContent: doc("Server body"),
      draftContent: doc("Initial offline draft"),
      updatedAt: 1_000,
    });
    vi.spyOn(store, "deleteOfflineDraft").mockRejectedValueOnce(new Error("Disk locked"));

    renderScreen(store);
    const banner = await screen.findByRole("region", { name: "Unpublished changes" });
    await user.click(within(banner).getByRole("button", { name: "Discard" }));
    await user.click(await within(banner).findByRole("button", { name: "Discard my draft" }));
    expect(await within(banner).findByRole("alert")).toHaveTextContent("Disk locked");

    const editor = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard(" kept typing");
    fireEvent.blur(editor);
    await waitFor(async () =>
      expect(JSON.stringify((await store.getOfflineDraft("d1"))?.draftContent)).toContain(
        "kept typing",
      ),
    );
  });

  it("does not open a later review by itself when the draft it was asked for is gone", async () => {
    const store = await seeded();
    queueUnpublishedReview({
      workspaceId: "w1",
      docId: "d1",
      origin: "offline",
      changesetId: null,
    });
    const { emit } = renderScreen(store);
    await screen.findByRole("textbox", { name: "Doc body" });

    h.convexQueries["bodies:getBody"] = () => ({ rev: 4, content: doc("Teammate body") });
    await act(async () => {
      await store.putOfflineDraft({
        docId: "d1",
        scopeKey: TEAM_SCOPE,
        baseBodyRev: 3,
        baseContent: doc("Server body"),
        draftContent: doc("A later offline edit"),
        updatedAt: 2_000,
      });
      emit();
    });
    expect(await screen.findByRole("tab", { name: /conflict/i })).toBeInTheDocument();
    expect(screen.queryByText("Teammate body")).not.toBeInTheDocument();
  });

  it("keeps the non-editable offline note visible alongside a file draft banner", async () => {
    h.online = false;
    h.queries["bodies:getBody"] = undefined;
    const store = await seeded([
      row("changesets", "cs-file", "user:m1", {
        status: "open",
        source: "file",
        name: "DOC-1 Runbook",
        updatedAt: 500,
      }),
      row("changesetOps", "op-file", "user:m1", {
        changesetId: "cs-file",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: TEAM_SCOPE,
        baseRev: 3,
        createdAt: 500,
        patch: {
          contentJson: JSON.stringify(doc("File edit")),
          baseContentJson: JSON.stringify(doc("Server body")),
        },
      }),
    ]);

    renderScreen(store);
    expect(await screen.findByRole("region", { name: "Unpublished changes" })).toBeInTheDocument();
    expect(
      screen.getByText("Open this doc while online once to edit it offline."),
    ).toBeInTheDocument();
  });

  it("opens DocMergeView from an outside Review handoff", async () => {
    const store = await seeded([
      row("changesets", "cs-file", "user:m1", {
        status: "open",
        source: "file",
        name: "DOC-1 Runbook",
        updatedAt: 500,
      }),
      row("changesetOps", "op-file", "user:m1", {
        changesetId: "cs-file",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: TEAM_SCOPE,
        baseRev: 3,
        createdAt: 500,
        patch: {
          contentJson: JSON.stringify(doc("Reviewed from outside")),
          baseContentJson: JSON.stringify(doc("Server body")),
        },
      }),
    ]);

    queueUnpublishedReview({
      workspaceId: "w1",
      docId: "d1",
      origin: "file",
      changesetId: "cs-file",
    });

    renderScreen(store);
    expect(await screen.findByText("Reviewed from outside")).toBeInTheDocument();
  });

  it("opens DocMergeView with the handed-off conflict for an agent proposal even while proposals are still loading", async () => {
    const store = await seeded([
      row("changesets", "cs-agent", "user:m1", {
        status: "open",
        source: "cli",
        name: "docs push: DOC-1",
        updatedAt: 500,
      }),
      row("changesetOps", "op-agent", "user:m1", {
        changesetId: "cs-agent",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: TEAM_SCOPE,
        baseRev: 2,
        createdAt: 500,
        patch: {
          contentJson: JSON.stringify(doc("Agent conflicting change")),
          baseContentJson: JSON.stringify(doc("Base body")),
        },
      }),
    ]);

    const conflict = await openProposal(
      { loadBody: async () => ({ rev: 3, content: doc("Teammate body") }) },
      {
        docId: "d1",
        scopeKey: TEAM_SCOPE,
        baseRev: 2,
        baseContent: doc("Base body"),
        content: doc("Agent conflicting change"),
      },
    );

    let releaseProposals: (() => void) | null = null;
    const realListRows = store.listRows.bind(store);
    vi.spyOn(store, "listRows").mockImplementation(async (table, filter) => {
      if (table === "changesets" && releaseProposals === null) {
        await new Promise<void>((resolve) => {
          releaseProposals = resolve;
        });
      }
      return realListRows(table, filter);
    });

    queueUnpublishedReview({
      workspaceId: "w1",
      docId: "d1",
      origin: "agent",
      changesetId: "cs-agent",
      draft: {
        changesetId: "cs-agent",
        opId: "op-agent",
        name: "docs push: DOC-1",
        source: "cli",
        docId: "d1",
        scopeKey: TEAM_SCOPE,
        baseRev: 2,
        content: doc("Agent conflicting change"),
        baseContent: doc("Base body"),
        metaKeys: [],
        savedAt: 500,
        updatedAt: 500,
      },
      conflict,
    });

    renderScreen(store);
    expect(await screen.findByText(/Agent conflicting change/)).toBeInTheDocument();
    expect(screen.getByText(/Teammate body/)).toBeInTheDocument();

    await waitFor(() => expect(releaseProposals).not.toBeNull());
    await act(async () => {
      releaseProposals!();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(screen.getByText(/Agent conflicting change/)).toBeInTheDocument();
  });
});
