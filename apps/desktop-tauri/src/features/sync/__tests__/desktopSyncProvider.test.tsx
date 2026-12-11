import { act, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { DesktopSyncProvider } from "../desktop-sync-provider";

const created = vi.hoisted(() => ({ args: [] as Record<string, unknown>[] }));
vi.mock("@rumik/application/sync", async (importOriginal) => {
  const original = await importOriginal<typeof import("@rumik/application/sync")>();
  return {
    ...original,
    createSyncEngine: (deps: Parameters<typeof original.createSyncEngine>[0]) => {
      created.args.push(deps as unknown as Record<string, unknown>);
      return original.createSyncEngine(deps);
    },
  };
});

const PROFILE = { deploymentUrl: "https://x.convex.cloud", userId: "u", workspaceId: "ws" };
const IDLE: SyncStatus = {
  state: "idle",
  pending: 0,
  rejected: 0,
  skippedOps: 0,
  lastSyncedAt: null,
};
const client = {
  connectionState: () => ({ isWebSocketConnected: true }),
  query: async () => ({}),
  mutation: async () => ({}),
  watchQuery: () => ({ onUpdate: () => () => {}, localQueryResult: () => undefined }),
} as never;

/** `holdIdle`: `idle()` waits until `releaseIdle()`, as a round in flight would. Real ones always end. */
function fakeEngine({ holdIdle = false } = {}) {
  const order: string[] = [];
  let releaseIdle: () => void = () => {};
  const engine = {
    start: vi.fn(() => order.push("start")),
    stop: vi.fn(() => order.push("stop")),
    idle: vi.fn(() => {
      order.push("idle");
      return holdIdle ? new Promise<void>((resolve) => (releaseIdle = resolve)) : Promise.resolve();
    }),
    syncOnce: vi.fn(async () => {}),
    subscribe: () => () => {},
    getStatus: () => IDLE,
  } as unknown as SyncEngine;
  return { engine, order, releaseIdle: () => releaseIdle() };
}

function fakeStore(order: string[] = []) {
  return Object.assign(new MemoryLocalStore(), {
    close: vi.fn(async () => {
      order.push("close");
    }),
  });
}

const noop = () => {};

function renderProvider(props: Partial<Parameters<typeof DesktopSyncProvider>[0]>) {
  return render(
    <DesktopSyncProvider
      profile={PROFILE}
      convexClient={client}
      onSessionExpired={noop}
      onSignOut={noop}
      {...props}
    >
      <p>inside</p>
    </DesktopSyncProvider>,
  );
}

describe("desktop sync provider", () => {
  it("opens one store and starts one engine under StrictMode", async () => {
    const { engine } = fakeEngine();
    const openStore = vi.fn(async () => fakeStore());
    render(
      <StrictMode>
        <DesktopSyncProvider
          profile={PROFILE}
          convexClient={client}
          openStore={openStore}
          engine={engine}
          onSessionExpired={noop}
          onSignOut={noop}
        >
          <p>inside</p>
        </DesktopSyncProvider>
      </StrictMode>,
    );
    expect(await screen.findByText("inside")).toBeInTheDocument();
    expect(openStore).toHaveBeenCalledTimes(1);
    expect(engine.start).toHaveBeenCalledTimes(1);
  });

  it("stops the engine and waits for its round before closing the store, and never clears it", async () => {
    const { engine, order, releaseIdle } = fakeEngine({ holdIdle: true });
    const store = fakeStore(order);
    const clear = vi.spyOn(store, "clear");
    const view = renderProvider({ openStore: async () => store, engine });
    await screen.findByText("inside");

    view.unmount();
    await waitFor(() => expect(order).toContain("idle"));
    expect(order).toEqual(["start", "stop", "idle"]);
    expect(store.close).not.toHaveBeenCalled();

    releaseIdle();
    await waitFor(() => expect(store.close).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["start", "stop", "idle", "close"]);
    expect(clear).not.toHaveBeenCalled();
  });

  it("closes a profile before it opens the next one", async () => {
    const order: string[] = [];
    const first = fakeEngine({ holdIdle: true });
    const second = fakeEngine();
    const openStore = vi.fn(async (profile: { workspaceId: string }) => {
      order.push(`open ${profile.workspaceId}`);
      return fakeStore(order);
    });
    const view = renderProvider({ openStore, engine: first.engine });
    await screen.findByText("inside");

    view.unmount();
    renderProvider({
      profile: { ...PROFILE, workspaceId: "ws-2" },
      openStore,
      engine: second.engine,
    });
    // The second open waits behind the first close, which waits behind the first idle.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual(["open ws"]);

    first.releaseIdle();
    await waitFor(() => expect(order).toEqual(["open ws", "close", "open ws-2"]));
  });

  it("builds the engine over the opened store with body prefetch on", async () => {
    created.args.length = 0;
    const store = fakeStore();
    renderProvider({ openStore: async () => store });
    await screen.findByText("inside");
    expect(created.args).toHaveLength(1);
    expect(created.args[0]).toMatchObject({ store, prefetchBodies: true });
  });

  it("syncs when the window goes online or offline", async () => {
    const { engine } = fakeEngine();
    renderProvider({ openStore: async () => fakeStore(), engine });
    await screen.findByText("inside");
    act(() => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("offline"));
    });
    expect(engine.syncOnce).toHaveBeenCalledTimes(2);
  });

  it("shows the open error and the update line, and signs out from its only button", async () => {
    const onSignOut = vi.fn();
    renderProvider({
      openStore: async () => {
        throw new Error("NewerSchema");
      },
      onSignOut,
    });
    expect(await screen.findByText("NewerSchema")).toBeInTheDocument();
    screen.getByRole("button", { name: "Sign out" }).click();
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});
