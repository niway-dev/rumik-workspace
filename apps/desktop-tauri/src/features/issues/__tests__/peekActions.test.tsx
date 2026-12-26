import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSyncEngine } from "@rumik/application/sync";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { FeedOp, ISyncTransport } from "@rumik/domain/repositories";
import { ROWS, WORKSPACE_ID, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  // jsdom has no pointer capture; sonner asks for it when a toast is pressed.
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

type WriteCall = {
  fn: string;
  args: Record<string, unknown>;
  scopeKey: string;
  optimistic: { table: string; id: string; scopeKey: string; data: Record<string, unknown> };
};
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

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

const MOVE_ISSUE = getFunctionName(api.issues.moveIssue);

const openPeek = async (
  user: ReturnType<typeof userEvent.setup>,
  title = "Fix login redirect",
  peekName = "Issue peek",
) => {
  await user.click(await screen.findByRole("button", { name: title }));
  return screen.findByRole("complementary", { name: peekName });
};
const menuOf = (peek: HTMLElement) => within(peek).getByRole("button", { name: "Issue actions" });
const moveToTeam = async (
  user: ReturnType<typeof userEvent.setup>,
  label = "Move to Operations (OPS)",
) => {
  const trigger = await screen.findByRole("menuitem", { name: "Move to team" });
  trigger.focus();
  await user.keyboard("{ArrowRight}");
  await user.click(await screen.findByRole("menuitem", { name: label }));
};

describe("archive and move from the peek (desktop)", () => {
  it("archives through the outbox with an optimistic archivedAt, and closes the peek", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const peek = await openPeek(user);

    await user.click(menuOf(peek));
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:archiveIssue",
      scopeKey: "team:t1",
      args: { workspaceId: WORKSPACE_ID, issueId: "i1" },
      optimistic: { table: "issues", id: "i1", data: { archivedAt: expect.any(Number) } },
    });
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: "Fix login redirect" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Write the docs" })).toBeInTheDocument();
  });

  it("leaves another issue's peek open when the archive finishes late", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const write = vi.mocked(engine.write);
    const queue = write.getMockImplementation();
    let finish = () => {};
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    write.mockImplementationOnce(async (item) => {
      await held;
      return queue!(item);
    });
    const peek = await openPeek(user);
    await user.click(menuOf(peek));
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));
    await user.click(screen.getByRole("button", { name: "Write the docs" }));

    finish();

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Fix login redirect" })).not.toBeInTheDocument(),
    );
    const open = screen.getByRole("complementary", { name: "Issue peek" });
    expect(within(open).getByDisplayValue("Write the docs")).toBeInTheDocument();
  });

  it("moves with a live moveIssue to the chosen team, and closes the peek", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    const { engine } = await renderShell({ mutation });
    const peek = await openPeek(user);

    await user.click(menuOf(peek));
    await moveToTeam(user);

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
    expect(getFunctionName(ref)).toBe(MOVE_ISSUE);
    expect(args).toEqual({
      workspaceId: WORKSPACE_ID,
      operationId: expect.any(String),
      issueId: "i1",
      toTeamId: "t2",
    });
    expect(engine.write).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
  });

  it("shows the error and keeps the peek open when the move fails", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw new ConvexError({ code: "FORBIDDEN", message: "no" });
    });
    await renderShell({ mutation });
    const peek = await openPeek(user);

    await user.click(menuOf(peek));
    await moveToTeam(user);

    expect(await within(peek).findByRole("alert")).toHaveTextContent(
      "You don't have permission to do that.",
    );
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
  });

  it("offers only the other warm teams", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t3"],
      rows: [...ROWS, row("teams", "t3", "ws", { key: "PLT", name: "Platform" })],
    });
    await renderShell({ store });
    const peek = await openPeek(user);

    await user.click(menuOf(peek));
    const trigger = await screen.findByRole("menuitem", { name: "Move to team" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");

    expect(await screen.findByRole("menuitem", { name: "Move to Platform (PLT)" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /Operations/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Engineering/ })).not.toBeInTheDocument();
  });

  it("hides Move to team when this is the only warm team", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: ["ws", "team:t1"] });
    await renderShell({ store });
    const peek = await openPeek(user);

    await user.click(menuOf(peek));

    expect(await screen.findByRole("menuitem", { name: "Archive issue" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /^Move to/ })).toBeNull();
    expect(screen.queryByText("No other team to move to")).toBeNull();
  });

  it("is disabled in Draft mode, with the reason", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: ["ws", "team:t1", "team:t2", "user:m1"] });
    await renderShell({ store });
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    const peek = await openPeek(user);

    await user.click(menuOf(peek));
    expect(await screen.findByRole("menuitem", { name: "Archive issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Archive issue" })).toHaveAccessibleDescription(
      "Archive and move are live changes. Turn off My drafts first.",
    );
  });

  it("is disabled for an issue the server has not accepted yet", async () => {
    const user = userEvent.setup();
    await renderShell();
    const peek = await openPeek(user, "Offline draft login");

    await user.click(menuOf(peek));
    expect(await screen.findByRole("menuitem", { name: "Archive issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Archive issue" })).toHaveAccessibleDescription(
      "This issue is still syncing.",
    );
  });

  it("is disabled while offline, with the reason", async () => {
    const user = userEvent.setup();
    await renderShell({ status: { state: "offline" } });
    const peek = await openPeek(user);

    await user.click(menuOf(peek));
    expect(await screen.findByRole("menuitem", { name: "Archive issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Archive issue" })).toHaveAccessibleDescription(
      "You're offline. Archive and move need a connection.",
    );
  });

  it("renders its labels in Spanish", async () => {
    const user = userEvent.setup();
    await renderShell({ locale: "es" });
    const peek = await openPeek(user, "Fix login redirect", "Panel de la incidencia");

    await user.click(within(peek).getByRole("button", { name: "Acciones de la incidencia" }));

    expect(await screen.findByRole("menuitem", { name: "Archivar incidencia" })).toBeVisible();
    const move = screen.getByRole("menuitem", { name: "Mover a un equipo" });
    move.focus();
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitem", { name: "Mover a Operations (OPS)" })).toBeVisible();
  });
});

describe("delete and Undo from the peek (desktop)", () => {
  const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
    const peek = await openPeek(user);
    await user.click(menuOf(peek));
    return peek;
  };
  const peekIsGone = () =>
    waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
  const row1 = () => screen.queryByRole("button", { name: "Fix login redirect" });

  it("deletes without asking, closes the peek, and Undo brings the issue back", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await openMenu(user);

    await user.click(await screen.findByRole("menuitem", { name: "Delete issue" }));

    await peekIsGone();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(writes(engine)).toHaveLength(1);
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:deleteIssues",
      scopeKey: "team:t1",
      args: { workspaceId: WORKSPACE_ID, issueIds: ["i1"] },
    });
    await waitFor(() => expect(row1()).not.toBeInTheDocument());
    expect(await screen.findByText("“Fix login redirect” moved to Trash")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]).toMatchObject({
      fn: "issues:restoreIssues",
      args: { issueIds: ["i1"] },
    });
    await waitFor(() => expect(row1()).toBeInTheDocument());
  });

  it("offers the Trash from the toast", async () => {
    const user = userEvent.setup();
    await renderShell();
    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Delete issue" }));

    await user.click(await screen.findByRole("button", { name: "Open Trash" }));

    expect(await screen.findByRole("heading", { name: "Trash" })).toBeInTheDocument();
  });

  it("archives with the same toast, and Undo restores", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await openMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));
    await peekIsGone();
    expect(await screen.findByText("“Fix login redirect” archived")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]).toMatchObject({
      fn: "issues:restoreIssues",
      args: { issueIds: ["i1"] },
    });
    await waitFor(() => expect(row1()).toBeInTheDocument());
  });

  it("deletes while offline, and the server gets it when the connection returns", async () => {
    const user = userEvent.setup();
    const store = await seedStore();
    const server = issueServer("i1", "team:t1");
    const engine = createSyncEngine({ store, transport: server.transport, now: () => Date.now() });
    await renderShell({ store, engine });
    await act(() => engine.syncOnce());
    await openMenu(user);
    expect(await screen.findByRole("menuitem", { name: "Archive issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await user.click(screen.getByRole("menuitem", { name: "Delete issue" }));

    await peekIsGone();
    expect(server.calls).toEqual([]);
    expect(await store.listOutbox()).toHaveLength(1);
    expect((await store.getRow("issues", "i1"))!.data.deletedAt).toEqual(expect.any(Number));

    server.reachable = true;
    act(() => void window.dispatchEvent(new Event("online")));

    await waitFor(async () =>
      expect((await store.getRow("issues", "i1"))!.data.deletedAt).toBe(SERVER_DELETED_AT),
    );
    expect(server.calls).toEqual([
      {
        fn: "issues:deleteIssues",
        args: { workspaceId: WORKSPACE_ID, issueIds: ["i1"], operationId: expect.any(String) },
      },
    ]);
    expect(await store.listOutbox()).toEqual([]);
    expect(await store.listRejected()).toEqual([]);
    expect(row1()).not.toBeInTheDocument();
  });

  it("turns Delete off in Draft mode, with the reason", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: ["ws", "team:t1", "team:t2", "user:m1"] });
    const { engine } = await renderShell({ store });
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    await openMenu(user);

    const remove = await screen.findByRole("menuitem", { name: "Delete issue" });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription(
      "Delete is not part of a draft. Turn off My drafts first.",
    );
    expect(writes(engine)).toHaveLength(0);
  });

  it("turns Delete off for an issue that is still syncing", async () => {
    const user = userEvent.setup();
    await renderShell();
    const peek = await openPeek(user, "Offline draft login");
    await user.click(menuOf(peek));

    const remove = await screen.findByRole("menuitem", { name: "Delete issue" });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription("This issue is still syncing.");
  });
});
