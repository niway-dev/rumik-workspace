import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSyncEngine } from "@rumik/application/sync";
import type { FeedOp, ISyncTransport } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "./replicaFixtures";

const OTHER_ID = "0190a000-0000-7000-8000-000000000002";
const COLD_ID = "0190a000-0000-7000-8000-000000000003";

/** What each live query answers; `undefined` means "still loading". */
let live: Record<string, unknown> = {};
const { mutations, toastSuccess, toastError, online } = vi.hoisted(() => ({
  /** One stable mock per mutation name, so a test can read what the screen called. */
  mutations: new Map<string, ReturnType<typeof import("vitest").vi.fn>>(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  online: { reachable: true },
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
    error: null,
    isFetching: false,
    refetch: async () => ({ data: undefined, isError: false }),
  }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  const { vi: viMock } = await import("vitest");
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: viMock.fn() };
  return {
    useConvex: () => client,
    useMutation: (ref: never) => {
      const name = nameOf(ref);
      if (!mutations.has(name))
        mutations.set(
          name,
          viMock.fn(async () => undefined),
        );
      return mutations.get(name);
    },
  };
});
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => online.reachable }));

import { issueActionsDisabledReason } from "@/lib/issue-actions";
import { TeamIssues } from "../team-issues";

const SERVER_DELETED_AT = 5_000;

/**
 * The server's side of one issue: unreachable until told otherwise, then it takes the queued call
 * and feeds the change back with its own time.
 */
function issueServer(issueId: string, scopeKey: string) {
  const server = {
    reachable: false,
    calls: [] as { fn: string; args: Record<string, unknown> }[],
    transport: {} as ISyncTransport,
  };
  const deletion: FeedOp = {
    seq: 2,
    operationId: "server-op",
    kind: "update",
    scopeKey,
    rootKind: "issue",
    rootId: issueId,
    entityKind: "issue",
    entityId: issueId,
    patch: { archivedAt: SERVER_DELETED_AT, deletedAt: SERVER_DELETED_AT },
    rootRev: 2,
    actor: { kind: "member", id: "m1" },
    createdAt: SERVER_DELETED_AT,
  };
  server.transport = {
    isOnline: () => server.reachable,
    watchHeads: () => () => {},
    pull: async ({ clientAccessVersion, cursors }) => ({
      kind: "ok",
      accessVersion: clientAccessVersion,
      scopes: [
        {
          scopeKey,
          hasMore: false,
          ops: server.calls.length > 0 && (cursors[scopeKey] ?? 0) < 2 ? [deletion] : [],
        },
      ],
    }),
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async () => ({ kind: "gone" }),
    query: async () => null,
    call: async (fn, args) => {
      server.calls.push({ fn, args });
      return null;
    },
  };
  return server;
}

let onSearchChange = vi.fn();
const props = () => ({
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange,
  onOpenIssue: () => {},
  onLeave: vi.fn(),
});

beforeEach(() => {
  mutations.clear();
  online.reachable = true;
  onSearchChange = vi.fn();
  live = { "workspaces:getWorkspace": { me: { memberId: "m1" }, branchNameTemplate: null } };
});
afterEach(() => vi.clearAllMocks());

/** Warm in this team and in `Platform`; `Cold` is a team the member is not in. */
async function warmTeams(issues = [issueRow("i1", 1, { title: "Sign in", sortKey: "a0" })]) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, issues);
  await store.setAccessState({
    accessVersion: 2,
    scopes: ["ws", TEAM_SCOPE, `team:${OTHER_ID}`],
  });
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", { name: "Core", key: "CORE" }),
      row("teams", OTHER_ID, "ws", { name: "Platform", key: "PLT" }),
      row("teams", COLD_ID, "ws", { name: "Cold", key: "CLD" }),
    ],
    deletes: [],
    cursor: { scopeKey: "ws", seq: 2 },
  });
  return store;
}

const openMenu = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(await screen.findByRole("button", { name: "Issue actions" }));

const moveToTeam = async (
  user: ReturnType<typeof userEvent.setup>,
  label = "Move to Platform (PLT)",
) => {
  const trigger = await screen.findByRole("menuitem", { name: "Move to team" });
  trigger.focus();
  await user.keyboard("{ArrowRight}");
  await user.click(await screen.findByRole("menuitem", { name: label }));
};

/** Opens the menu and checks that Archive is off, with the reason under it. */
const expectArchiveOff = async (user: ReturnType<typeof userEvent.setup>, reason: string) => {
  await openMenu(user);
  const archive = await screen.findByRole("menuitem", { name: "Archive issue" });
  expect(archive).toHaveAttribute("aria-disabled", "true");
  expect(archive).toHaveAccessibleDescription(reason);
};

describe("archive and move from the peek", () => {
  it("archives through the outbox with an optimistic archivedAt and closes the peek", async () => {
    const store = await warmTeams();
    const { engine } = renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);
    const user = userEvent.setup();

    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      fn: string;
      scopeKey: string;
      args: Record<string, unknown>;
      optimistic: { id: string; data: Record<string, unknown> };
    };
    expect(item.fn).toBe("issues:archiveIssue");
    expect(item.args).toEqual({ workspaceId: "w1", issueId: "i1" });
    expect(item.scopeKey).toBe(TEAM_SCOPE);
    expect(item.optimistic.id).toBe("i1");
    expect(typeof item.optimistic.data.archivedAt).toBe("number");
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ peek: undefined }));
    expect(toastSuccess).toHaveBeenCalledWith("“Sign in” archived", expect.anything());
  });

  it("leaves another issue's peek open when the archive finishes late", async () => {
    const store = await warmTeams([
      issueRow("i1", 1, { title: "Sign in", sortKey: "a0" }),
      issueRow("i2", 2, { title: "Sign out", sortKey: "a1" }),
    ]);
    const { engine, rerender } = renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);
    let finish = () => {};
    engine.write.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));

    rerender(
      <SyncContextProvider engine={engine} store={store}>
        <TeamIssues {...props()} peek="NIW-2" />
      </SyncContextProvider>,
    );
    finish();

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("“Sign in” archived", expect.anything()),
    );
    expect(onSearchChange).not.toHaveBeenCalled();
  });

  it("keeps the peek open and toasts when the archive cannot be queued", async () => {
    const store = await warmTeams();
    const { engine } = renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);
    engine.write.mockRejectedValueOnce(new Error("disk full"));
    const user = userEvent.setup();

    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(onSearchChange).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("moves with the live mutation to the chosen team and closes the peek", async () => {
    const store = await warmTeams();
    const { engine } = renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);
    const user = userEvent.setup();

    await openMenu(user);
    await moveToTeam(user);

    await waitFor(() => expect(mutations.get("issues:moveIssue")).toHaveBeenCalledTimes(1));
    expect(mutations.get("issues:moveIssue")).toHaveBeenCalledWith({
      workspaceId: "w1",
      operationId: expect.any(String),
      issueId: "i1",
      toTeamId: OTHER_ID,
    });
    expect(engine.write).not.toHaveBeenCalled();
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ peek: undefined }));
    expect(toastSuccess).toHaveBeenCalledWith("Moved to Platform");
  });

  it("offers only the other warm teams", async () => {
    const store = await warmTeams();
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);
    const user = userEvent.setup();

    await openMenu(user);
    const trigger = await screen.findByRole("menuitem", { name: "Move to team" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");

    expect(await screen.findByRole("menuitem", { name: "Move to Platform (PLT)" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /Core/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Cold/ })).toBeNull();
  });

  it("keeps the peek open and toasts when the move fails", async () => {
    const store = await warmTeams();
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Issue actions" });
    // The screen created the mock on its first render: make the next move reject.
    mutations.get("issues:moveIssue")!.mockRejectedValueOnce(new Error("nope"));

    await openMenu(user);
    await moveToTeam(user);

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(onSearchChange).not.toHaveBeenCalled();
  });

  it("is disabled in Draft mode, with the reason", async () => {
    const store = await warmTeams();
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);
    const user = userEvent.setup();
    const trigger = await screen.findByRole("button", { name: "Issue actions" });
    expect(trigger).toBeEnabled();

    await user.click(await screen.findByRole("switch", { name: "My drafts" }));

    // The menu still opens (copying changes nothing); archive and move are what is off.
    await expectArchiveOff(user, "Archive and move are live changes. Turn off My drafts first.");
  });

  it("is disabled for an issue the server has not numbered yet", async () => {
    const store = await warmTeams([issueRow("i9", null, { sortKey: "a0" })]);
    renderInSync(<TeamIssues {...props()} peek="i9" />, store);

    await expectArchiveOff(userEvent.setup(), "This issue is still syncing.");
  });

  it("is disabled for an admin outside the team", async () => {
    live = {
      ...live,
      "statuses:listStatuses": [{ id: "s1", name: "Todo", category: "unstarted", position: 0 }],
      "issues:listTeamIssues": [],
      "issues:getIssueByKey": {
        id: "i1",
        key: "NIW-1",
        teamId: TEAM_ID,
        title: "Sign in",
        statusId: "s1",
        priority: 0,
        labelIds: [],
        rev: 1,
        sortKey: "a",
      },
      "labels:listLabels": [],
      "members:listMembers": [],
      "projects:listProjects": [],
    };
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    renderInSync(<TeamIssues {...props()} isAdmin peek="NIW-1" />, store);

    await expectArchiveOff(userEvent.setup(), "You are not in this team.");
  });

  it("is disabled offline, with the connection reason", async () => {
    online.reachable = false;
    const store = await warmTeams();
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);

    await expectArchiveOff(
      userEvent.setup(),
      "You're offline. Archive and move need a connection.",
    );
  });
});

/** The engine applies each write to the store, as the real one does: an Undo reads those rows. */
async function openPeek(options: { onOpenTrash?(): void; peek?: string } = {}) {
  const store = await warmTeams();
  const { peek = "NIW-1", ...rest } = options;
  const { engine, emit } = renderInSync(<TeamIssues {...props()} {...rest} peek={peek} />, store);
  engine.write.mockImplementation(
    async (item: { optimistic?: never; optimisticRows?: never[] }) => {
      const rows = item.optimisticRows ?? (item.optimistic === undefined ? [] : [item.optimistic]);
      await store.applyBatch({ upserts: rows, deletes: [] });
      await emit();
    },
  );
  return { engine, store, user: userEvent.setup() };
}

type Write = { fn: string; args: Record<string, unknown> };
const writesOf = (engine: { write: { mock: { calls: unknown[][] } } }) =>
  engine.write.mock.calls.map(([item]) => item as Write);

type ToastOptions = {
  action: { label: string; onClick(): void };
  cancel?: { label: string; onClick(): void };
};
/** The options of the toast that said `message`. */
const toastOf = async (message: string) => {
  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(message, expect.anything()));
  return toastSuccess.mock.calls.find(([said]) => said === message)![1] as ToastOptions;
};

describe("delete and Undo from the peek", () => {
  const remove = async (user: ReturnType<typeof userEvent.setup>) => {
    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Delete issue" }));
  };

  it("deletes without asking, closes the peek, and Undo brings the issue back", async () => {
    const { engine, store, user } = await openPeek();

    await remove(user);

    const toast = await toastOf("“Sign in” moved to Trash");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ peek: undefined }));
    expect(writesOf(engine).map((item) => item.fn)).toEqual(["issues:deleteIssues"]);
    expect(writesOf(engine)[0]!.args).toEqual({ workspaceId: "w1", issueIds: ["i1"] });

    toast.action.onClick();

    expect(toast.action.label).toBe("Undo");
    await waitFor(() =>
      expect(writesOf(engine).map((item) => item.fn)).toEqual([
        "issues:deleteIssues",
        "issues:restoreIssues",
      ]),
    );
    expect((await store.getRow("issues", "i1"))!.data.deletedAt).toBeUndefined();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("offers the Trash from the toast", async () => {
    const onOpenTrash = vi.fn();
    const { user } = await openPeek({ onOpenTrash });

    await remove(user);
    const toast = await toastOf("“Sign in” moved to Trash");
    toast.cancel!.onClick();

    expect(toast.cancel!.label).toBe("Open Trash");
    expect(onOpenTrash).toHaveBeenCalledTimes(1);
  });

  it("archives with the same toast, and Undo restores", async () => {
    const { engine, store, user } = await openPeek();

    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));
    (await toastOf("“Sign in” archived")).action.onClick();

    await waitFor(() =>
      expect(writesOf(engine).map((item) => item.fn)).toEqual([
        "issues:archiveIssue",
        "issues:restoreIssues",
      ]),
    );
    expect((await store.getRow("issues", "i1"))!.data.archivedAt).toBeUndefined();
  });

  it("says that a failed Undo left the issue in Trash", async () => {
    const { engine, user } = await openPeek();

    await remove(user);
    const toast = await toastOf("“Sign in” moved to Trash");
    engine.write.mockRejectedValueOnce(new Error("disk full"));
    toast.action.onClick();

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringMatching(/^Could not restore “Sign in”:/),
        expect.anything(),
      ),
    );
  });

  it("deletes while offline, and the server gets it when the connection returns", async () => {
    online.reachable = false;
    const store = await warmTeams();
    const server = issueServer("i1", TEAM_SCOPE);
    const engine = createSyncEngine({ store, transport: server.transport, now: () => Date.now() });
    render(
      <SyncContextProvider engine={engine} store={store}>
        <TeamIssues {...props()} peek="NIW-1" />
      </SyncContextProvider>,
    );
    engine.start();
    const user = userEvent.setup();

    await openMenu(user);
    expect(await screen.findByRole("menuitem", { name: "Archive issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: "Delete issue" }));

    await toastOf("“Sign in” moved to Trash");
    await act(() => engine.syncOnce());
    expect(server.calls).toEqual([]);
    expect(await store.listOutbox()).toHaveLength(1);
    expect((await store.getRow("issues", "i1"))!.data.deletedAt).toEqual(expect.any(Number));

    server.reachable = true;
    await act(() => engine.syncOnce());

    expect(server.calls).toEqual([
      {
        fn: "issues:deleteIssues",
        args: { workspaceId: "w1", issueIds: ["i1"], operationId: expect.any(String) },
      },
    ]);
    expect((await store.getRow("issues", "i1"))!.data.deletedAt).toBe(SERVER_DELETED_AT);
    expect(await store.listOutbox()).toEqual([]);
    expect(await store.listRejected()).toEqual([]);
    engine.stop();
    await engine.idle();
  });

  const expectDeleteOff = async (user: ReturnType<typeof userEvent.setup>, reason: string) => {
    await openMenu(user);
    const item = await screen.findByRole("menuitem", { name: "Delete issue" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription(reason);
  };

  it("is disabled in Draft mode", async () => {
    const { user } = await openPeek();
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));

    await expectDeleteOff(user, "Delete is not part of a draft. Turn off My drafts first.");
  });

  it("is disabled for an issue the server has not numbered yet", async () => {
    const store = await warmTeams([issueRow("i9", null, { sortKey: "a0" })]);
    renderInSync(<TeamIssues {...props()} peek="i9" />, store);

    await expectDeleteOff(userEvent.setup(), "This issue is still syncing.");
  });

  it("is disabled for an admin outside the team", async () => {
    live = {
      ...live,
      "statuses:listStatuses": [{ id: "s1", name: "Todo", category: "unstarted", position: 0 }],
      "issues:listTeamIssues": [],
      "issues:getIssueByKey": {
        id: "i1",
        key: "NIW-1",
        teamId: TEAM_ID,
        title: "Sign in",
        statusId: "s1",
        priority: 0,
        labelIds: [],
        rev: 1,
        sortKey: "a",
      },
      "labels:listLabels": [],
      "members:listMembers": [],
      "projects:listProjects": [],
    };
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    renderInSync(<TeamIssues {...props()} isAdmin peek="NIW-1" />, store);

    await expectDeleteOff(userEvent.setup(), "You are not in this team.");
  });
});

describe("issueActionsDisabledReason", () => {
  const base = { readOnly: false, draftMode: false, unsynced: false };

  it("is null when online and no other block applies", () => {
    expect(issueActionsDisabledReason(base)).toBeNull();
    expect(issueActionsDisabledReason({ ...base, online: true })).toBeNull();
  });

  it("returns the offline reason when online is false", () => {
    expect(issueActionsDisabledReason({ ...base, online: false })).toBe(
      "You're offline. Archive and move need a connection.",
    );
  });

  it("keeps the precedence readOnly, draftMode, unsynced, then offline", () => {
    expect(
      issueActionsDisabledReason({
        readOnly: true,
        draftMode: true,
        unsynced: true,
        online: false,
      }),
    ).toBe("You are not in this team.");
    expect(
      issueActionsDisabledReason({
        readOnly: false,
        draftMode: true,
        unsynced: true,
        online: false,
      }),
    ).toBe("Archive and move are live changes. Turn off My drafts first.");
    expect(
      issueActionsDisabledReason({
        readOnly: false,
        draftMode: false,
        unsynced: true,
        online: false,
      }),
    ).toBe("This issue is still syncing.");
  });
});
