import "fake-indexeddb/auto";
import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ISyncTransport } from "@rumik/domain/repositories";
import { IndexedDbLocalStore } from "@rumik/infra-sync";
import { FakeLocks } from "@rumik/infra-sync/testing";
import { useSyncStatus } from "@rumik/sync-react";

const calls: { fn: string; args: Record<string, unknown> }[] = [];
let online = true;
let holdPull: Promise<void> | null = null;
let holdCall: Promise<void> | null = null;
let currentSession: { user: { id: string } } | null = { user: { id: "u1" } };

// The Convex transport is replaced by one that records pushes; the store and engine are real.
vi.mock("@rumik/infra-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/infra-sync")>()),
  createConvexSyncTransport: (): ISyncTransport => ({
    pull: async () => {
      await holdPull;
      if (!online)
        throw new (await import("@rumik/domain/repositories")).TransportError("OFFLINE", "offline");
      return { kind: "ok", accessVersion: 0, scopes: [] };
    },
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async () => ({ kind: "gone" }),
    query: async () => null,
    call: async (fn, args) => {
      calls.push({ fn, args });
      await holdCall;
      return null;
    },
    isOnline: () => online,
    watchHeads: () => () => {},
  }),
}));
vi.mock("convex/react", () => ({ useConvex: () => ({}) }));
vi.mock("@/hooks/use-session", () => ({
  useSession: () => ({ session: currentSession }),
}));
vi.mock("@/env/client", () => ({ env: { VITE_CONVEX_URL: "https://dev.convex.cloud" } }));

import { SyncProvider } from "../sync-provider";

const profile = { deploymentUrl: "https://dev.convex.cloud", userId: "u1", workspaceId: "w1" };
const locks = new FakeLocks();

function Pending() {
  const { pending } = useSyncStatus();
  return <p data-testid="pending">{pending}</p>;
}

async function leaveQueued(workspaceId = "w1", userId = "u1", keepOpen = false) {
  const tab = await IndexedDbLocalStore.open({ ...profile, workspaceId, userId, locks });
  await tab.enqueue({
    operationId: "op-typed",
    fn: "issues:updateIssue",
    args: { operationId: "op-typed", title: "typed before the reload" },
    scopeKey: "team:A",
    createdAt: 1,
    attempts: 0,
  });
  if (!keepOpen) await tab.close();
  return tab;
}

beforeEach(() => {
  calls.length = 0;
  online = true;
  holdPull = null;
  holdCall = null;
  currentSession = { user: { id: "u1" } };
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
});
afterEach(async () => {
  Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
  vi.restoreAllMocks();
  const clean = await IndexedDbLocalStore.open({ ...profile, locks, adoptOnOpen: false });
  await clean.clear();
  await clean.close();
});

describe("SyncProvider keeps the queued changes across a reload (AC22)", () => {
  it("restores the edits queued before the reload, counts them and pushes them", async () => {
    await leaveQueued();
    render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      fn: "issues:updateIssue",
      args: { operationId: "op-typed", title: "typed before the reload" },
    });
    await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("0"));
  });

  it("counts the restored edits and keeps them queued while the network is down", async () => {
    online = false;
    await leaveQueued();
    render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("1"));
    expect(calls).toHaveLength(0);
  });

  it("counts the restored edits before the first pull answers", async () => {
    let release = () => {};
    holdPull = new Promise<void>((resolve) => {
      release = resolve;
    });
    await leaveQueued();
    render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("1"));
    release();
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it("restores the queue once under StrictMode, whose first mount must not take it", async () => {
    await leaveQueued();
    render(
      <StrictMode>
        <SyncProvider workspaceId="w1">
          <Pending />
        </SyncProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toHaveLength(1);
  });

  it("adopts the queue of a tab that was open at load as soon as it closes", async () => {
    const other = await leaveQueued("w1", "u1", true);
    render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await screen.findByTestId("pending");
    expect(calls).toHaveLength(0);
    await act(async () => {
      await other.close();
    });
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it("adopts a queue left while the tab was open when the tab is shown again", async () => {
    render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await screen.findByTestId("pending");
    await leaveQueued();
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it("keeps the replica when the session answers null for a moment", async () => {
    await leaveQueued();
    online = false;
    const view = render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("1"));
    currentSession = null;
    view.rerender(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByTestId("pending")).toHaveTextContent("1");
  });

  it("does not hand another workspace's queue to this one", async () => {
    await leaveQueued("w2");
    render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("pending")).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toHaveLength(0);
    expect(screen.getByTestId("pending")).toHaveTextContent("0");
  });

  it("lets a push in flight finish before it releases the lock on unmount", async () => {
    let release = () => {};
    holdCall = new Promise<void>((resolve) => {
      release = resolve;
    });
    await leaveQueued();
    const lockNames: string[] = [];
    const request = locks.request.bind(locks);
    vi.spyOn(locks, "request").mockImplementation((name, options, callback) => {
      lockNames.push(name);
      return request(name, options, callback);
    });
    const view = render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    const tabLock = lockNames[0];
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The push has not answered: another tab must not be able to take the queue and push it too.
    expect(locks.isHeld(tabLock)).toBe(true);
    const other = await IndexedDbLocalStore.open({ ...profile, locks, adoptOnOpen: false });
    expect(await other.adoptOrphans()).toBe(0);
    release();
    await waitFor(() => expect(locks.isHeld(tabLock)).toBe(false));
    await other.close();
  });

  it("releases its lock on unmount so the next tab adopts what is still queued", async () => {
    online = false;
    await leaveQueued();
    const view = render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("1"));
    view.unmount();
    await waitFor(async () => {
      const next = await IndexedDbLocalStore.open({ ...profile, locks });
      const queued = (await next.listOutbox()).map((item) => item.operationId);
      await next.close();
      expect(queued).toEqual(["op-typed"]);
    });
  });

  it("falls back to a memory store when the browser has no Web Locks", async () => {
    Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(
      <SyncProvider workspaceId="w1">
        <Pending />
      </SyncProvider>,
    );
    await screen.findByTestId("pending");
    expect(warn).toHaveBeenCalled();
  });
});
