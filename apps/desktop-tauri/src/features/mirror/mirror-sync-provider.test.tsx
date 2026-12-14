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
}));

vi.mock("@rumik/application/docs", () => ({ syncMirror: h.syncMirror }));
vi.mock("@rumik/sync-react", () => ({
  appendToOpenChangeset: h.append,
  useDocsExplorer: () => h.explorer.value,
  useReplicaScopes: () => h.scopes.value,
  useSyncEngine: () => ({ engine: {}, store: {} }),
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
});
