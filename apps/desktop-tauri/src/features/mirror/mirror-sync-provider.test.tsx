import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  syncMirror: vi.fn(async () => ({
    exported: 1,
    updated: 0,
    imported: 0,
    restored: 0,
    retired: 0,
    attention: [],
    at: 1,
  })),
  getConfig: vi.fn(async () => ({ root: "/r" as string | null })),
  setConfig: vi.fn(async (_profile: unknown, root: string | null) => ({ root })),
  scopes: {
    value: { warm: ["ws", "user:m1"], ready: ["ws", "user:m1"] } as
      | { warm: string[]; ready: string[] }
      | undefined,
  },
  explorer: {
    value: {
      state: "ready",
      docs: [],
      folders: [],
      teamNames: { t1: "Platform" },
    } as unknown,
  },
  online: { value: true },
  append: vi.fn(async () => {}),
  store: {
    access: { scopes: ["ws", "user:m1"] } as { scopes: string[] } | null,
    cursors: { ws: 1, "user:m1": 1 } as Record<string, number>,
    hydrating: [] as { rootKind: string; rootId: string }[],
  },
  snapshot: {
    value: {
      state: "ready",
      docs: [],
      folders: [],
      teamNames: { t1: "Platform" },
    } as unknown,
  },
}));

vi.mock("@rumik/application/docs", () => ({ syncMirror: h.syncMirror }));
vi.mock("@rumik/sync-react", () => ({
  appendToOpenChangeset: h.append,
  readDocsSnapshot: async () => h.snapshot.value,
  serializeOnStore: (_store: unknown, task: () => Promise<unknown>) => task(),
  useDocsExplorer: () => h.explorer.value,
  useReplicaScopes: () => h.scopes.value,
  useSyncEngine: () => ({
    engine: {},
    store: {
      getAccessState: async () => h.store.access,
      getCursors: async () => h.store.cursors,
      listPendingHydration: async () => h.store.hydrating,
    },
  }),
}));
vi.mock("@/bindings", () => ({
  commands: { mirrorGetConfig: h.getConfig, mirrorSetConfig: h.setConfig },
}));
vi.mock("@/lib/use-online", () => ({ useOnline: () => h.online.value }));
vi.mock("@/features/sync/desktop-sync-provider", () => ({
  useConvexClient: () => ({}),
  useDesktopProfile: () => ({ deploymentUrl: "https://x", userId: "u", workspaceId: "w1" }),
}));
vi.mock("./mirror-ports", () => ({
  fileEditOp: (input: unknown) => input,
  mirrorCodec: {},
  mirrorFsOf: () => ({}),
  mirrorManifestOf: () => ({}),
  mirrorServerOf: () => ({}),
}));

import { MirrorSyncProvider, useMirror } from "./mirror-sync-provider";

function Probe() {
  const mirror = useMirror();
  return (
    <div>
      <span data-testid="status">{mirror.status}</span>
      <span data-testid="exported">{mirror.report?.exported ?? "none"}</span>
      <span data-testid="error">{mirror.error ?? "none"}</span>
      <button onClick={() => void mirror.syncNow()}>sync</button>
      <button onClick={() => void mirror.setRoot(null)}>off</button>
    </div>
  );
}

const mount = () =>
  render(
    <MirrorSyncProvider>
      <Probe />
    </MirrorSyncProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.getConfig.mockResolvedValue({ root: "/r" });
  h.scopes.value = { warm: ["ws", "user:m1"], ready: ["ws", "user:m1"] };
  h.explorer.value = { state: "ready", docs: [], folders: [], teamNames: { t1: "Platform" } };
  h.online.value = true;
  h.store.access = { scopes: ["ws", "user:m1"] };
  h.store.cursors = { ws: 1, "user:m1": 1 };
  h.store.hydrating = [];
  h.snapshot.value = { state: "ready", docs: [], folders: [], teamNames: { t1: "Platform" } };
});

describe("MirrorSyncProvider", () => {
  it("runs a pass once the mirror is on and the replica is complete, and keeps its report", async () => {
    mount();
    await waitFor(() => expect(h.syncMirror).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("exported")).toHaveTextContent("1");
    expect(screen.getByTestId("status")).toHaveTextContent("idle");
    const [, input] = h.syncMirror.mock.calls[0] as unknown as [
      unknown,
      { teamNames: Map<string, string> },
    ];
    expect(input.teamNames.get("t1")).toBe("Platform");
  });

  it("never runs while a warm scope has not finished its first snapshot", async () => {
    h.scopes.value = { warm: ["ws", "user:m1", "team:t1"], ready: ["ws", "user:m1"] };
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("waiting"));
    expect(h.syncMirror).not.toHaveBeenCalled();
  });

  it("never runs while the explorer is still syncing", async () => {
    h.explorer.value = { state: "syncing" };
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("waiting"));
    expect(h.syncMirror).not.toHaveBeenCalled();
  });

  it("does nothing while the mirror is off", async () => {
    h.getConfig.mockResolvedValue({ root: null });
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("off"));
    expect(h.syncMirror).not.toHaveBeenCalled();
  });

  it("says it is offline and does not run a pass", async () => {
    h.online.value = false;
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("offline"));
    expect(h.syncMirror).not.toHaveBeenCalled();
  });

  it("shows a pass that failed outright", async () => {
    h.syncMirror.mockRejectedValueOnce(new Error("The mirror folder does not exist."));
    mount();
    await waitFor(() => expect(h.syncMirror).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("idle"));
    expect(screen.getByTestId("error")).toHaveTextContent("The mirror folder does not exist.");
  });

  it("syncs on demand, and clears the report when the folder is turned off", async () => {
    mount();
    await waitFor(() => expect(h.syncMirror).toHaveBeenCalledTimes(1));
    await act(async () => screen.getByText("sync").click());
    expect(h.syncMirror).toHaveBeenCalledTimes(2);
    await act(async () => screen.getByText("off").click());
    expect(h.setConfig).toHaveBeenCalledWith(expect.anything(), null);
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("off"));
    expect(screen.getByTestId("exported")).toHaveTextContent("none");
  });

  it("does not run when a scope of the access state has no cursor yet, even if a render says ready", async () => {
    h.store.access = { scopes: ["ws", "user:m1", "team:t1"] };
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("idle"));
    expect(h.syncMirror).not.toHaveBeenCalled();
    await act(async () => screen.getByText("sync").click());
    expect(h.syncMirror).not.toHaveBeenCalled();
  });

  it("does not run while a doc still has to hydrate", async () => {
    h.store.hydrating = [{ rootKind: "doc", rootId: "d1" }];
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("idle"));
    await act(async () => screen.getByText("sync").click());
    expect(h.syncMirror).not.toHaveBeenCalled();
  });

  it("does not run on a snapshot that is not ready", async () => {
    h.snapshot.value = { state: "syncing" };
    mount();
    await act(async () => screen.getByText("sync").click());
    expect(h.syncMirror).not.toHaveBeenCalled();
  });

  it("waits for a pass in flight before it changes the folder", async () => {
    let finish: () => void = () => {};
    h.syncMirror.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              exported: 0,
              updated: 0,
              imported: 0,
              restored: 0,
              retired: 0,
              attention: [],
              at: 1,
            });
        }) as never,
    );
    mount();
    await waitFor(() => expect(h.syncMirror).toHaveBeenCalledTimes(1));
    let changed: Promise<void> | undefined;
    await act(async () => {
      changed = Promise.resolve(screen.getByText("off").click());
    });
    expect(h.setConfig).not.toHaveBeenCalled();
    await act(async () => {
      finish();
      await changed;
    });
    await waitFor(() => expect(h.setConfig).toHaveBeenCalledWith(expect.anything(), null));
  });

  it("starts no pass on the old folder while the core is switching folders", async () => {
    mount();
    await waitFor(() => expect(h.syncMirror).toHaveBeenCalledTimes(1));
    let switched: () => void = () => {};
    h.setConfig.mockImplementationOnce(
      (_profile: unknown, root: string | null) =>
        new Promise((resolve) => {
          switched = () => resolve({ root });
        }),
    );
    await act(async () => screen.getByText("off").click());
    await waitFor(() => expect(h.setConfig).toHaveBeenCalledTimes(1));
    // A timer or a focus would call the same `run`.
    await act(async () => screen.getByText("sync").click());
    expect(h.syncMirror).toHaveBeenCalledTimes(1);
    await act(async () => switched());
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("off"));
    expect(h.syncMirror).toHaveBeenCalledTimes(1);
  });

  it("names each file changeset after its document and passes docId to appendToOpenChangeset", async () => {
    h.snapshot.value = {
      state: "ready",
      docs: [
        {
          id: "d1",
          number: 12,
          scopeKey: "ws",
          title: "Launch plan",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        },
        {
          id: "d2",
          number: 13,
          scopeKey: "ws",
          title: "Runbook",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        },
      ],
      folders: [],
      teamNames: { t1: "Platform" },
    };
    h.syncMirror.mockImplementationOnce((async (deps: {
      changeset: { appendFileEdit(input: unknown): Promise<void> };
    }) => {
      await deps.changeset.appendFileEdit({
        docId: "d1",
        scopeKey: "ws",
        baseRev: 1,
        contentJson: "{}",
        fileHash: "h1",
      });
      await deps.changeset.appendFileEdit({
        docId: "d2",
        scopeKey: "ws",
        baseRev: 2,
        contentJson: "{}",
        fileHash: "h2",
      });
      return {
        exported: 0,
        updated: 0,
        imported: 2,
        restored: 0,
        retired: 0,
        attention: [],
        at: 1,
      };
    }) as never);
    mount();
    await waitFor(() => expect(h.append).toHaveBeenCalledTimes(2));
    expect(h.append).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ docId: "d1" }),
      { source: "file", docId: "d1", name: "DOC-12 Launch plan" },
    );
    expect(h.append).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ docId: "d2" }),
      { source: "file", docId: "d2", name: "DOC-13 Runbook" },
    );
  });
});
