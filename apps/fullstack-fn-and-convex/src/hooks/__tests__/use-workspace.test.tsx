import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";

type Workspaces = { workspaceId: string; slug: string; name: string; role: "member" | "admin" }[];
type Teams = { teamId: string; key: string; name: string; timezone?: string | null }[];

let liveWorkspaces: Workspaces | undefined;
let liveTeams: Teams | undefined;
let replicaTeams: LocalRow[] | undefined;
let warmScopes: string[] | undefined;
let userId: string | null = "user-1";
const stored = new Map<string, string>();

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: JSON.stringify(options.queryKey).includes("listMyWorkspaces")
      ? liveWorkspaces
      : liveTeams,
  }),
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (fn: unknown, args: unknown) => ({ queryKey: [String(fn), args] }),
}));
vi.mock("@rumik/convex-api/convex/_generated/api", () => ({
  api: {
    workspaces: { listMyWorkspaces: "listMyWorkspaces" },
    teams: { listTeams: "listTeams" },
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useRouteContext: ({ select }: { select: (context: { userId: string | null }) => unknown }) =>
    select({ userId }),
}));
vi.mock("@rumik/sync-react", () => ({
  useReplicaRows: () => replicaTeams,
  useReplicaScopes: () => (warmScopes === undefined ? undefined : { warm: warmScopes, ready: [] }),
}));
vi.mock("@/env/client", () => ({ env: { VITE_CONVEX_URL: "https://x.convex.cloud" } }));
const wipeRevokedWorkspace = vi.fn(async () => ({ wiped: true }));
vi.mock("@/lib/sync/open-web-replica", () => ({
  wipeRevokedWorkspace: (...args: unknown[]) =>
    (wipeRevokedWorkspace as (...a: unknown[]) => unknown)(...args),
}));

import { useTeamByKey, useWorkspaceBySlug } from "../use-workspace";
import { readWorkspaceHint, rememberWorkspaces } from "@/lib/sync/workspace-hint";

const DEPLOYMENT = "https://x.convex.cloud";
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
};

beforeEach(() => {
  stored.clear();
  wipeRevokedWorkspace.mockClear();
  liveWorkspaces = undefined;
  liveTeams = undefined;
  replicaTeams = undefined;
  warmScopes = undefined;
  userId = "user-1";
  vi.stubGlobal("localStorage", storage);
});

describe("useWorkspaceBySlug", () => {
  it("is loading when nothing is known", () => {
    const { result } = renderHook(() => useWorkspaceBySlug("acme"));
    expect(result.current).toEqual({ status: "loading" });
  });

  it("stands in with the hinted id (and never more than member) until Convex answers", () => {
    rememberWorkspaces(storage, DEPLOYMENT, "user-1", [{ slug: "acme", workspaceId: "w1" }]);
    const { result } = renderHook(() => useWorkspaceBySlug("acme"));
    expect(result.current).toEqual({ status: "ready", workspaceId: "w1", role: "member" });
  });

  it("does not use another member's hint", () => {
    rememberWorkspaces(storage, DEPLOYMENT, "user-2", [{ slug: "acme", workspaceId: "w1" }]);
    const { result } = renderHook(() => useWorkspaceBySlug("acme"));
    expect(result.current).toEqual({ status: "loading" });
  });

  it("the live answer wins, carries the real role and refreshes the hints", async () => {
    rememberWorkspaces(storage, DEPLOYMENT, "user-1", [{ slug: "acme", workspaceId: "stale" }]);
    liveWorkspaces = [{ workspaceId: "w1", slug: "acme", name: "Acme", role: "admin" }];
    const { result } = renderHook(() => useWorkspaceBySlug("acme"));
    expect(result.current).toEqual({ status: "ready", workspaceId: "w1", role: "admin" });
    await waitFor(() =>
      expect(readWorkspaceHint(storage, DEPLOYMENT, "user-1", "acme")).toBe("w1"),
    );
  });

  it("a slug that is no longer listed is missing, even with an old hint", () => {
    rememberWorkspaces(storage, DEPLOYMENT, "user-1", [{ slug: "acme", workspaceId: "w1" }]);
    liveWorkspaces = [];
    const { result } = renderHook(() => useWorkspaceBySlug("acme"));
    expect(result.current).toEqual({ status: "missing" });
  });
});

describe("useWorkspaceBySlug: workspaces that left the live answer", () => {
  it("wipes the replica folder of every workspace the last answer listed and this one does not", async () => {
    rememberWorkspaces(storage, DEPLOYMENT, "user-1", [
      { slug: "acme", workspaceId: "w1" },
      { slug: "beta", workspaceId: "w2" },
      { slug: "gamma", workspaceId: "w3" },
    ]);
    liveWorkspaces = [{ workspaceId: "w2", slug: "beta", name: "Beta", role: "member" }];
    renderHook(() => useWorkspaceBySlug("beta"));
    await waitFor(() => expect(wipeRevokedWorkspace).toHaveBeenCalledTimes(2));
    const wiped = wipeRevokedWorkspace.mock.calls.map((call) => (call as unknown[])[0]);
    expect(wiped).toEqual(
      expect.arrayContaining([
        { deploymentUrl: DEPLOYMENT, userId: "user-1", workspaceId: "w1" },
        { deploymentUrl: DEPLOYMENT, userId: "user-1", workspaceId: "w3" },
      ]),
    );
  });

  it("wipes nothing while every remembered workspace is still listed, or before any answer", async () => {
    rememberWorkspaces(storage, DEPLOYMENT, "user-1", [{ slug: "acme", workspaceId: "w1" }]);
    const { rerender } = renderHook(() => useWorkspaceBySlug("acme"));
    expect(wipeRevokedWorkspace).not.toHaveBeenCalled();
    liveWorkspaces = [{ workspaceId: "w1", slug: "acme", name: "Acme", role: "member" }];
    rerender();
    await waitFor(() =>
      expect(readWorkspaceHint(storage, DEPLOYMENT, "user-1", "acme")).toBe("w1"),
    );
    expect(wipeRevokedWorkspace).not.toHaveBeenCalled();
  });
});

describe("useTeamByKey", () => {
  const team = (id: string, key: string): LocalRow => ({
    table: "teams",
    id,
    scopeKey: "ws",
    rev: 1,
    data: { key, name: `Team ${key}`, defaultStatusId: "s1" },
  });

  it("is loading until Convex answers unless the replica may stand in", () => {
    replicaTeams = [team("t1", "ENG")];
    warmScopes = ["ws", "team:t1"];
    const { result } = renderHook(() => useTeamByKey("w1", "ENG"));
    expect(result.current).toEqual({ status: "loading" });
  });

  it("a warm team in the replica stands in while the live query has no data", () => {
    replicaTeams = [team("t1", "ENG")];
    warmScopes = ["ws", "team:t1"];
    const { result } = renderHook(() => useTeamByKey("w1", "ENG", { fromReplica: true }));
    expect(result.current).toEqual({
      status: "ready",
      teamId: "t1",
      name: "Team ENG",
      key: "ENG",
      defaultStatusId: "s1",
      timezone: null,
      isMember: true,
      myRole: null,
    });
  });

  it("a team that is not warm does not stand in", () => {
    replicaTeams = [team("t1", "ENG")];
    warmScopes = ["ws"];
    const { result } = renderHook(() => useTeamByKey("w1", "ENG", { fromReplica: true }));
    expect(result.current).toEqual({ status: "loading" });
  });

  it("the live answer replaces the stand-in", () => {
    replicaTeams = [team("t1", "ENG")];
    warmScopes = ["ws", "team:t1"];
    liveTeams = [
      {
        teamId: "t1",
        key: "ENG",
        name: "Engineering",
        defaultStatusId: "s1",
        isMember: true,
        myRole: "lead",
      } as Teams[number],
    ];
    const { result } = renderHook(() => useTeamByKey("w1", "ENG", { fromReplica: true }));
    expect(result.current).toMatchObject({ status: "ready", name: "Engineering", myRole: "lead" });
  });

  const live = (teamId: string, key: string) =>
    ({ teamId, key, name: `Team ${key}`, isMember: true, myRole: "lead" }) as Teams[number];

  it("follows the team it found when a page renames its key", () => {
    liveTeams = [live("t1", "ENG")];
    const { result, rerender } = renderHook(
      ({ key }) => useTeamByKey("w1", key, { followRename: true }),
      { initialProps: { key: "ENG" } },
    );

    // The list reflects the new key while the address still has the old one.
    liveTeams = [live("t1", "CORE")];
    rerender({ key: "ENG" });
    expect(result.current).toMatchObject({ status: "ready", teamId: "t1", key: "CORE" });

    rerender({ key: "CORE" });
    expect(result.current).toMatchObject({ status: "ready", teamId: "t1", key: "CORE" });
  });

  it("is missing once the followed team is gone", () => {
    liveTeams = [live("t1", "ENG")];
    const { result, rerender } = renderHook(() =>
      useTeamByKey("w1", "ENG", { followRename: true }),
    );

    liveTeams = [live("t2", "OPS")];
    rerender();

    expect(result.current).toEqual({ status: "missing" });
  });

  it("does not follow a rename unless asked to", () => {
    liveTeams = [live("t1", "ENG")];
    const { result, rerender } = renderHook(() => useTeamByKey("w1", "ENG"));

    liveTeams = [live("t1", "CORE")];
    rerender();

    expect(result.current).toEqual({ status: "missing" });
  });
});
