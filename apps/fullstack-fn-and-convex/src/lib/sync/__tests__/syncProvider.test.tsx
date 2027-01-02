import { StrictMode, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TransportError, type ISyncTransport, type LocalRow } from "@rumik/domain/repositories";
import { retiredKeyOf, userHashOf } from "@rumik/infra-sync/web-sqlite";
import { useReplicaRows, useSyncEngine, useSyncStatus } from "@rumik/sync-react";

const calls: { tab: string; fn: string; args: Record<string, unknown> }[] = [];
let pulls = 0;
let holdPull: Promise<void> | null = null;
let pullError: TransportError | null = null;
let authenticated = true;
let authLoading = false;
let online = true;
const restoreIdentity = vi.fn(async () => {});
/** One tab's Convex client: a test that needs two tabs with different identities passes one each. */
type FakeClient = {
  tab: string;
  signedIn: () => boolean;
  connectionState: () => { isWebSocketConnected: boolean };
};
function fakeClient(tab: string, signedIn: () => boolean): FakeClient {
  return { tab, signedIn, connectionState: () => ({ isWebSocketConnected: true }) };
}
let currentSession: { user: { id: string } } | null = { user: { id: "user-1" } };

// The Convex transport is replaced by one that records calls; the replica and engine are real.
vi.mock("@rumik/infra-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/infra-sync")>()),
  createConvexSyncTransport: (client: FakeClient): ISyncTransport => ({
    pull: async () => {
      pulls += 1;
      await holdPull;
      if (pullError !== null) throw pullError;
      if (!client.signedIn()) throw new TransportError("UNAUTHENTICATED", "no token");
      return { kind: "ok", accessVersion: 0, scopes: [] };
    },
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async () => ({ kind: "gone" }),
    query: async () => null,
    call: async (fn, args) => {
      calls.push({ tab: client.tab, fn, args });
      return null;
    },
    isOnline: () => online,
    // Answers on subscribe, as Convex does (docs/features/scoped-sync.md, The client engine).
    watchHeads: (onChange) => {
      const answer = setTimeout(onChange, 0);
      return () => clearTimeout(answer);
    },
  }),
}));
vi.mock("convex/react", async () => {
  const { createContext, useContext } = await import("react");
  const Client = createContext(fakeClient("only", () => authenticated));
  return {
    ConvexProvider: ({ client, children }: { client: FakeClient; children: ReactNode }) => (
      <Client.Provider value={client}>{children}</Client.Provider>
    ),
    useConvex: () => useContext(Client),
    useConvexAuth: () => ({
      isAuthenticated: useContext(Client).signedIn(),
      isLoading: authLoading,
    }),
  };
});
vi.mock("@/hooks/use-session", () => ({
  useSession: () => ({ session: currentSession }),
}));
vi.mock("@/lib/auth/auth-client", () => ({ restoreIdentity: () => restoreIdentity() }));
vi.mock("@/env/client", () => ({
  env: { VITE_CONVEX_URL: "https://rumik-test.convex.cloud" },
}));

import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { messages } from "@rumik/i18n";
import { toast } from "sonner";
import { UnrebuiltReplicaError } from "../sqlite-worker-host";
import { SyncProvider } from "../sync-provider";
import { openWebReplica } from "../open-web-replica";
import { HANDOVER_GRACE_MS, WebSqliteCoordinator } from "../web-sqlite-coordinator";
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
  authenticated = true;
  authLoading = false;
  online = true;
  restoreIdentity.mockClear();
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

  describe("with a damaged replica", () => {
    const { damaged, unrecovered } = messages.en.replica;
    const notices = () => vi.mocked(toast.warning).mock.calls.map(([text]) => text);
    const mount = () =>
      render(
        <SyncProvider
          workspaceId={PROFILE.workspaceId}
          userId="user-1"
          deps={world.replicaDeps("T")}
        >
          <Titles />
        </SyncProvider>,
      );
    beforeEach(() => {
      vi.spyOn(toast, "warning");
    });
    afterEach(() => {
      document.cookie = "LOCALE=;max-age=0";
    });

    it("pushes the queue it was handed and says what could not be recovered", async () => {
      world.openError = new UnrebuiltReplicaError(
        {
          outbox: [
            {
              operationId: "typed-1",
              fn: "issues:updateIssue",
              args: { id: "i1" },
              scopeKey: "team:A",
              createdAt: 1,
              attempts: 0,
            },
          ],
          rejected: [],
          unreadable: ["offline_doc_drafts"],
        },
        new Error("no room"),
      );

      mount();

      await waitFor(() => expect(calls.map((call) => call.fn)).toContain("issues:updateIssue"));
      expect(notices()).toEqual(expect.arrayContaining([damaged, unrecovered]));
    });

    it("says it when a replica was rebuilt at open without everything", async () => {
      world.unrecovered = true;

      mount();

      await waitFor(() => expect(notices()).toContain(unrecovered));
      expect(notices()).not.toContain(damaged);
    });

    it("says it in the member's language", async () => {
      document.cookie = "LOCALE=es";
      world.unrecovered = true;

      mount();

      await waitFor(() => expect(notices()).toContain(messages.es.replica.unrecovered));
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
    // The text can be there before React ran the effect that listens.
    await act(async () => {});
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

  describe("when the Convex client loses its token", () => {
    let writeFrom: Record<string, (id: string) => Promise<void>> = {};

    function Probe({ tab }: { tab: string }) {
      const { engine } = useSyncEngine();
      const status = useSyncStatus();
      writeFrom[tab] = (id) =>
        engine.write({
          fn: "issues:createIssue",
          args: { id },
          scopeKey: "team:A",
          optimistic: issue(id, "new"),
          operationId: `op-${id}`,
        });
      return (
        <p data-testid={`status-${tab}`}>
          {`${status.state} ${status.errorCode ?? "-"} ${status.pending}`}
        </p>
      );
    }

    // Built once: a new `deps` object per render would be a new browser.
    let depsOf: Record<string, ReturnType<World["replicaDeps"]>> = {};
    const tabs = (...names: string[]) => (
      <>
        {names.map((name) => (
          <SyncProvider
            key={name}
            workspaceId={PROFILE.workspaceId}
            userId="user-1"
            deps={(depsOf[name] ??= world.replicaDeps(name))}
          >
            <Probe tab={name} />
          </SyncProvider>
        ))}
      </>
    );
    const statusOf = (tab: string) => screen.getByTestId(`status-${tab}`).textContent;

    beforeEach(() => {
      writeFrom = {};
      depsOf = {};
    });

    it("pushes what another tab queued once the token returns, without a reload", async () => {
      const view = render(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"));
      view.rerender(tabs("A", "B"));
      await waitFor(() => expect(statusOf("B")).toBe("idle - 0"));

      authenticated = false;
      pullError = new TransportError("UNAUTHENTICATED", "no token");
      view.rerender(tabs("A", "B"));
      await waitFor(() => expect(statusOf("B")).toBe("error UNAUTHENTICATED 0"));
      await act(() => writeFrom.B?.("i1") ?? Promise.resolve());
      await waitFor(() => expect(statusOf("B")).toBe("error UNAUTHENTICATED 1"));
      expect(calls).toEqual([]);

      authenticated = true;
      pullError = null;
      view.rerender(tabs("A", "B"));
      await waitFor(() => expect(statusOf("B")).toBe("idle - 0"));
      expect(calls.map((call) => call.args.operationId)).toEqual(["op-i1"]);
    });

    it("says it went offline while a token is still on its way", async () => {
      authenticated = false;
      authLoading = true;
      pullError = new TransportError("UNAUTHENTICATED", "no token yet");
      render(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("error UNAUTHENTICATED 0"));
      await act(() => settle());
      online = false;
      window.dispatchEvent(new Event("offline"));
      await waitFor(() => expect(statusOf("A")).toBe("offline - 0"));
    });

    it("recovers from a round that ran before the first token", async () => {
      authenticated = false;
      authLoading = true;
      pullError = new TransportError("UNAUTHENTICATED", "no token yet");
      const view = render(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("error UNAUTHENTICATED 0"));

      authenticated = true;
      authLoading = false;
      pullError = null;
      view.rerender(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"));
    });

    it("lets another tab push when only the tab that syncs lost its token", async () => {
      const signedOut = new Set<string>();
      const clients = Object.fromEntries(
        ["A", "B"].map((name) => [name, fakeClient(name, () => !signedOut.has(name))]),
      );
      const all = (...names: string[]) =>
        names.map((name) => (
          <ConvexProvider key={name} client={clients[name] as unknown as ConvexReactClient}>
            {tabs(name)}
          </ConvexProvider>
        ));
      const view = render(all("A"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"));
      view.rerender(all("A", "B"));
      await waitFor(() => expect(statusOf("B")).toBe("idle - 0"));

      signedOut.add("A");
      view.rerender(all("A", "B"));
      await waitFor(() => expect(statusOf("A")).toBe("error UNAUTHENTICATED 0"));
      await act(() => writeFrom.B?.("i1") ?? Promise.resolve());
      expect(calls).toEqual([]);
      // B can sync, so it does not repeat the leader's "signed out".
      expect(statusOf("B")).toBe("syncing - 1");

      // The grace passes; the next heartbeat hands the lead over.
      const now = Date.now;
      vi.spyOn(Date, "now").mockImplementation(() => now() + HANDOVER_GRACE_MS);
      await waitFor(() => expect(calls).toHaveLength(1), { timeout: 8_000 });
      expect(calls[0]).toMatchObject({ tab: "B", args: { operationId: "op-i1" } });
      await waitFor(() => expect(statusOf("B")).toBe("idle - 0"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"));
    }, 15_000);

    it("says why changes wait when the tab that syncs loses the token while idle", async () => {
      const view = render(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"));
      // Lets the rounds of the opening end, so only the lost token can start another.
      await act(() => settle());
      authenticated = false;
      pullError = new TransportError("UNAUTHENTICATED", "no token");
      view.rerender(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("error UNAUTHENTICATED 0"));
      await act(() => writeFrom.A?.("i1") ?? Promise.resolve());
      await waitFor(() => expect(statusOf("A")).toBe("error UNAUTHENTICATED 1"));
      expect(calls).toEqual([]);
    });

    const comeBack = () => document.dispatchEvent(new Event("visibilitychange"));

    it("pushes by itself after the server refused a round of a member who is signed in", async () => {
      const view = render(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"));
      pullError = new TransportError("UNAUTHENTICATED", "refused once");
      await act(() => writeFrom.A?.("i1") ?? Promise.resolve());
      await waitFor(() => expect(statusOf("A")).toBe("error UNAUTHENTICATED 1"));

      pullError = null;
      view.rerender(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"), { timeout: 4_000 });
      expect(calls.map((call) => call.args.operationId)).toEqual(["op-i1"]);
      // The engine runs again, so the next write needs no help.
      await act(() => writeFrom.A?.("i2") ?? Promise.resolve());
      await waitFor(() => expect(calls).toHaveLength(2));
    });

    it("pushes at once when the member comes back to any tab", async () => {
      const view = render(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"));
      view.rerender(tabs("A", "B"));
      await waitFor(() => expect(statusOf("B")).toBe("idle - 0"));
      pullError = new TransportError("UNAUTHENTICATED", "refused once");
      await act(() => writeFrom.B?.("i1") ?? Promise.resolve());
      await waitFor(() => expect(statusOf("A")).toBe("error UNAUTHENTICATED 1"));

      pullError = null;
      comeBack();
      // Sooner than the first retry of its own.
      await waitFor(() => expect(calls).toHaveLength(1), { timeout: 700 });
    });

    it("checks the session again when the member comes back to a tab without an identity", async () => {
      authenticated = false;
      render(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("error UNAUTHENTICATED 0"));
      restoreIdentity.mockClear();
      comeBack();
      expect(restoreIdentity).toHaveBeenCalledTimes(1);
    });

    it("asks nothing when the member comes back and everything is synced", async () => {
      render(tabs("A"));
      await waitFor(() => expect(statusOf("A")).toBe("idle - 0"));
      await act(() => settle());
      const before = pulls;
      comeBack();
      await act(() => settle());
      expect(pulls).toBe(before);
      expect(restoreIdentity).not.toHaveBeenCalled();
    });
  });
});
