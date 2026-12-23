import { StrictMode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TransportError, type ISyncTransport, type LocalRow } from "@rumik/domain/repositories";
import { retiredKeyOf, userHashOf } from "@rumik/infra-sync/web-sqlite";
import { useReplicaRows, useSyncEngine, useSyncStatus } from "@rumik/sync-react";

const calls: { fn: string; args: Record<string, unknown> }[] = [];
let pulls = 0;
let holdPull: Promise<void> | null = null;
let pullError: TransportError | null = null;
let currentSession: { user: { id: string } } | null = { user: { id: "user-1" } };

// The Convex transport is replaced by one that records calls; the replica and engine are real.
vi.mock("@rumik/infra-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/infra-sync")>()),
  createConvexSyncTransport: (): ISyncTransport => ({
    pull: async () => {
      pulls += 1;
      await holdPull;
      if (pullError !== null) throw pullError;
      return { kind: "ok", accessVersion: 0, scopes: [] };
    },
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async () => ({ kind: "gone" }),
    query: async () => null,
    call: async (fn, args) => {
      calls.push({ fn, args });
      return null;
    },
    isOnline: () => true,
    // Convex answers a new subscription with the current heads, and that answer starts the first
    // round. A write stored before `engine.start()` ran (a click ahead of React's effects on a busy
    // machine) is pushed by that round, so a fake that never answers would leave it queued.
    watchHeads: (onChange) => {
      const answer = setTimeout(onChange, 0);
      return () => clearTimeout(answer);
    },
  }),
}));
vi.mock("convex/react", () => ({ useConvex: () => ({}) }));
vi.mock("@/hooks/use-session", () => ({
  useSession: () => ({ session: currentSession }),
}));
vi.mock("@/env/client", () => ({
  env: { VITE_CONVEX_URL: "https://rumik-test.convex.cloud" },
}));

import { SyncProvider } from "../sync-provider";
import { openWebReplica } from "../open-web-replica";
import { WebSqliteCoordinator } from "../web-sqlite-coordinator";
import { PROFILE, World, warmSqlite } from "./webSqliteWorld";

/** Real timers here: React and the testing library need them; the worker runs in-process. */
const settle = (ms = 40) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const issue = (id: string, title: string, rev = 1): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev,
  data: { id, scopeKey: "team:A", title, updatedAt: rev },
});

function Titles() {
  const rows = useReplicaRows("issues");
  return <p data-testid="titles">{(rows ?? []).map((row) => String(row.data.title)).join("|")}</p>;
}

function Pending() {
  const { pending } = useSyncStatus();
  return <p data-testid="pending">{pending}</p>;
}

let world: World;

/** What the previous visit left in the file: the rows a warm reload paints. */
async function leaveWarmFile(rows: LocalRow[]) {
  const previous = await openWebReplica(PROFILE, { deps: world.replicaDeps("previous-visit") });
  await settle();
  await previous.store.applyBatch({ upserts: rows, deletes: [] });
  await previous.close();
  await settle();
}

beforeEach(async () => {
  await warmSqlite();
  calls.length = 0;
  pulls = 0;
  holdPull = null;
  pullError = null;
  currentSession = { user: { id: "user-1" } };
  world = new World();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SyncProvider over the SQLite replica", () => {
  it("paints the cached issues from OPFS before the server answers, then revalidates (AC12)", async () => {
    await leaveWarmFile([issue("i1", "cached one"), issue("i2", "cached two")]);
    let release = () => {};
    holdPull = new Promise<void>((resolve) => {
      release = resolve;
    });

    render(
      <SyncProvider workspaceId={PROFILE.workspaceId} userId="user-1" deps={world.replicaDeps("T")}>
        <Titles />
      </SyncProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("titles").textContent).toMatch(/cached one/));
    expect(screen.getByTestId("titles").textContent?.split("|").sort()).toEqual([
      "cached one",
      "cached two",
    ]);
    // The first round is in flight and still unanswered: the screen did not wait for it.
    await waitFor(() => expect(pulls).toBeGreaterThan(0));
    release();
    await settle();
    expect(screen.getByTestId("titles").textContent?.split("|").sort()).toEqual([
      "cached one",
      "cached two",
    ]);
  });

  it("opens with the server-rendered member id when the session has not answered yet", async () => {
    currentSession = null;
    await leaveWarmFile([issue("i1", "cached one")]);

    render(
      <SyncProvider workspaceId={PROFILE.workspaceId} userId="user-1" deps={world.replicaDeps("T")}>
        <Titles />
      </SyncProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("cached one"));
  });

  it("waits for a member id: nothing opens without the server's or the session's", async () => {
    currentSession = null;
    render(
      <SyncProvider workspaceId={PROFILE.workspaceId} deps={world.replicaDeps("T")}>
        <Titles />
      </SyncProvider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(screen.queryByTestId("titles")).toBeNull();
    expect(world.opens).toBe(0);
  });

  it("keeps the replica when the session answers null for a moment", async () => {
    await leaveWarmFile([issue("i1", "cached one")]);
    const view = render(
      <SyncProvider workspaceId={PROFILE.workspaceId} userId="user-1" deps={world.replicaDeps("T")}>
        <Titles />
      </SyncProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("cached one"));
    currentSession = null;
    view.rerender(
      <SyncProvider workspaceId={PROFILE.workspaceId} userId="user-1" deps={world.replicaDeps("T")}>
        <Titles />
      </SyncProvider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(screen.getByTestId("titles").textContent).toBe("cached one");
  });

  it("opens one replica under StrictMode and leaves no worker lock behind on unmount", async () => {
    const view = render(
      <StrictMode>
        <SyncProvider
          workspaceId={PROFILE.workspaceId}
          userId="user-1"
          deps={world.replicaDeps("T")}
        >
          <Pending />
        </SyncProvider>
      </StrictMode>,
    );
    await screen.findByTestId("pending");
    view.unmount();
    await waitFor(async () => {
      // A new tab can lead at once: nothing of the unmounted provider holds the workspace.
      const next = await openWebReplica(PROFILE, { deps: world.replicaDeps("next") });
      await settle();
      const rows = await next.store.listRows("issues");
      await next.close();
      expect(rows).toEqual([]);
    });
  });

  describe("without a usable replica (AC15)", () => {
    const Writer = () => {
      const { engine } = useSyncEngine();
      return (
        <button
          type="button"
          onClick={() =>
            void engine.write({
              fn: "issues:createIssue",
              args: { id: "i1" },
              scopeKey: "team:A",
              optimistic: issue("i1", "typed offline"),
              operationId: "op-1",
            })
          }
        >
          write
        </button>
      );
    };

    it("works online on a memory store in a browser without OPFS", async () => {
      render(
        <SyncProvider
          workspaceId={PROFILE.workspaceId}
          userId="user-1"
          deps={world.replicaDeps("T", { getOpfsRoot: null })}
        >
          <Titles />
          <Writer />
        </SyncProvider>,
      );
      await screen.findByText("write");
      await act(async () => {
        screen.getByText("write").click();
      });
      await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("typed offline"), {
        timeout: 5_000,
      });
      await waitFor(() => expect(calls).toHaveLength(1), { timeout: 5_000 });
      expect(world.opens).toBe(0);
    });

    it("keeps working when the pool cannot be installed (private mode)", async () => {
      world.openError = Object.assign(new Error("denied"), { name: "SecurityError" });
      render(
        <SyncProvider
          workspaceId={PROFILE.workspaceId}
          userId="user-1"
          deps={world.replicaDeps("T")}
        >
          <Titles />
          <Writer />
        </SyncProvider>,
      );
      await screen.findByText("write");
      await act(async () => {
        screen.getByText("write").click();
      });
      await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("typed offline"), {
        timeout: 5_000,
      });
      await waitFor(() => expect(calls).toHaveLength(1), { timeout: 5_000 });
    });
  });

  it("hands over to the route when the engine reports MEMBER_REVOKED", async () => {
    pullError = new TransportError("MEMBER_REVOKED", "no longer a member");
    const onRevoked = vi.fn();
    render(
      <SyncProvider
        workspaceId={PROFILE.workspaceId}
        userId="user-1"
        onRevoked={onRevoked}
        deps={world.replicaDeps("T")}
      >
        <Pending />
      </SyncProvider>,
    );
    await waitFor(() => expect(onRevoked).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(onRevoked).toHaveBeenCalledTimes(1);
  });

  it("sign-out writes the retired marker and stops the replica", async () => {
    let signOut: () => Promise<void> = async () => {};
    function Capture() {
      signOut = useSyncEngine().signOutLocal;
      return <Pending />;
    }
    render(
      <SyncProvider workspaceId={PROFILE.workspaceId} userId="user-1" deps={world.replicaDeps("T")}>
        <Capture />
      </SyncProvider>,
    );
    await screen.findByTestId("pending");
    await act(async () => {
      await signOut();
    });
    const userHash = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
    // The mocked env points at `PROFILE.deploymentUrl`, so the marker is the member's own.
    expect(world.storage.getItem(retiredKeyOf(userHash))).not.toBeNull();
  });

  it("flushes body reads when the tab is hidden, and does not on pagehide (the worker is gone by then)", async () => {
    const flush = vi.spyOn(WebSqliteCoordinator.prototype, "flushBodyAccess");
    render(
      <SyncProvider workspaceId={PROFILE.workspaceId} userId="user-1" deps={world.replicaDeps("T")}>
        <Pending />
      </SyncProvider>,
    );
    await screen.findByTestId("pending");
    flush.mockClear();

    window.dispatchEvent(new Event("pagehide"));
    expect(flush).not.toHaveBeenCalled();

    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(flush).not.toHaveBeenCalled();
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(flush).toHaveBeenCalledTimes(1);
  });
});
