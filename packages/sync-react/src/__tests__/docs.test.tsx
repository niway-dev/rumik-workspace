import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { SyncContextProvider, useDocSearch, useDocsExplorer } from "../index";

function harness(opts: { ready?: string[] } = {}) {
  const store = new MemoryLocalStore();
  const listeners = new Set<() => void>();
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  const row = (
    table: string,
    id: string,
    scopeKey: string,
    data: Record<string, unknown>,
  ): LocalRow => ({ table, id, scopeKey, rev: 1, data: { id, ...data } });
  const scopes = ["ws", "user:M", "team:T", "team:U"];
  const upserts: LocalRow[] = [
    row("teams", "T", "ws", { key: "WEB", name: "Web" }),
    row("teams", "U", "ws", { key: "API", name: "Api" }),
    row("teams", "X", "ws", { key: "OPS", name: "Ops" }),
    row("docFolders", "f1", "ws", { name: "Handbook", sortKey: "a" }),
    row("docs", "d1", "ws", {
      number: 1,
      title: "Onboarding guide",
      status: "published",
      folderId: "f1",
      ownerMemberId: "M",
      tags: ["hr"],
    }),
    row("docs", "d2", "team:T", {
      number: 2,
      title: "Web runbook",
      status: "draft",
      ownerMemberId: "M",
      tags: [],
    }),
    row("docs", "d3", "user:M", {
      number: 3,
      title: "Private notes",
      status: "draft",
      ownerMemberId: "M",
      tags: [],
    }),
    row("docGrants", "g1", "team:T", {
      docId: "d9",
      sourceTeamId: "X",
      granteeTeamId: "T",
      role: "view",
      docNumber: 9,
      docTitle: "Ops policy",
      docStatus: "published",
    }),
  ];
  const seed = async () => {
    await store.setAccessState({ accessVersion: 1, scopes });
    await store.applyBatch({ upserts, deletes: [] });
    for (const scope of opts.ready ?? scopes) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
    }
    listeners.forEach((listener) => listener());
  };
  const put = async (
    table: string,
    id: string,
    scopeKey: string,
    data: Record<string, unknown>,
  ) => {
    await store.applyBatch({ upserts: [row(table, id, scopeKey, data)], deletes: [] });
    listeners.forEach((listener) => listener());
  };
  return { wrapper, seed, put };
}

describe("useDocsExplorer", () => {
  it("says syncing until the ws and user scopes have a cursor", async () => {
    const { wrapper, seed } = harness({ ready: ["team:T"] });
    const { result } = renderHook(() => useDocsExplorer(), { wrapper });
    await act(seed);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.state).toBe("syncing");
  });

  it("builds the four trees for every joined team in Workspace Docs", async () => {
    const { wrapper, seed } = harness();
    const { result } = renderHook(() => useDocsExplorer(), { wrapper });
    await act(seed);
    await waitFor(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") return;
    const titles = result.current.sections.map((section) => section.title);
    expect(titles).toEqual([
      "WORKSPACE",
      "WEB",
      "API",
      "SHARED WITH WEB",
      "SHARED WITH API",
      "PRIVATE",
    ]);
    const shared = result.current.sections.find((section) => section.title === "SHARED WITH WEB");
    expect(shared?.nodes[0]).toMatchObject({ kind: "shared", label: "Ops policy", key: "DOC-9" });
    expect(shared?.nodes[0]).toMatchObject({ sourceLabel: "Ops (shared)" });
  });

  it("narrows the team sections to one team in a team's Docs", async () => {
    const { wrapper, seed } = harness();
    const { result } = renderHook(() => useDocsExplorer({ teamId: "T" }), { wrapper });
    await act(seed);
    await waitFor(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") return;
    expect(result.current.sections.map((section) => section.title)).toEqual([
      "WORKSPACE",
      "WEB",
      "SHARED WITH WEB",
      "PRIVATE",
    ]);
  });
});

describe("useDocSearch", () => {
  it("finds docs by title prefix through the replica index", async () => {
    const { wrapper, seed } = harness();
    const { result } = renderHook(() => useDocSearch("onb"), { wrapper });
    await act(seed);
    await waitFor(() => expect(result.current.hits?.map((hit) => hit.key)).toEqual(["DOC-1"]));
  });

  it("returns nothing for an empty query", async () => {
    const { wrapper, seed } = harness();
    const { result } = renderHook(() => useDocSearch("  "), { wrapper });
    await act(seed);
    expect(result.current.hits).toEqual([]);
  });

  it.each(["DOC-3", "doc-3", "doc 3", "doc3", "#3", "3"])(
    "finds a doc by its key written as %s",
    async (query) => {
      const { wrapper, seed } = harness();
      const { result } = renderHook(() => useDocSearch(query), { wrapper });
      await act(seed);
      await waitFor(() => expect(result.current.hits?.map((hit) => hit.key)).toEqual(["DOC-3"]));
    },
  );

  it("finds a doc shared with the member's team by its key", async () => {
    const { wrapper, seed } = harness();
    const { result } = renderHook(() => useDocSearch("doc-9"), { wrapper });
    await act(seed);
    await waitFor(() =>
      expect(result.current.hits).toEqual([
        { id: "d9", number: 9, key: "DOC-9", title: "Ops policy", scopeKey: "team:X" },
      ]),
    );
  });

  it("puts the exact key first and keeps the title matches of bare digits", async () => {
    const { wrapper, seed, put } = harness();
    const { result } = renderHook(() => useDocSearch("2"), { wrapper });
    await act(seed);
    await act(() => put("docs", "d7", "ws", { number: 7, title: "2 year plan", updatedAt: 99 }));
    await waitFor(() =>
      expect(result.current.hits?.map((hit) => hit.key)).toEqual(["DOC-2", "DOC-7"]),
    );
  });

  it("lists a doc once when its key and its title both match", async () => {
    const { wrapper, seed, put } = harness();
    const { result } = renderHook(() => useDocSearch("7"), { wrapper });
    await act(seed);
    await act(() => put("docs", "d7", "ws", { number: 7, title: "7 wonders" }));
    await waitFor(() => expect(result.current.hits?.map((hit) => hit.key)).toEqual(["DOC-7"]));
  });

  it("skips an archived doc and follows a doc that appears later", async () => {
    const { wrapper, seed, put } = harness();
    const { result } = renderHook(() => useDocSearch("doc-7"), { wrapper });
    await act(seed);
    await act(() => put("docs", "d7", "ws", { number: 7, title: "Gone", archivedAt: 5 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.hits).toEqual([]);
    await act(() => put("docs", "d8", "ws", { number: 7, title: "Back" }));
    await waitFor(() => expect(result.current.hits?.map((hit) => hit.title)).toEqual(["Back"]));
  });

  it("says it is loading, not empty, before a query is first answered", async () => {
    const { wrapper, seed } = harness();
    const { result } = renderHook(() => useDocSearch("onb"), { wrapper });
    expect(result.current).toEqual({ hits: undefined, loading: true });
    await act(seed);
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it("is not loading for a blank query", () => {
    const { wrapper } = harness();
    const { result } = renderHook(() => useDocSearch("  "), { wrapper });
    expect(result.current).toEqual({ hits: [], loading: false });
  });

  it("keeps the previous rows while the next query is read", async () => {
    const { wrapper, seed } = harness();
    const seen: { query: string; keys: string[] | undefined; loading: boolean }[] = [];
    const { result, rerender } = renderHook(
      ({ query }) => {
        const search = useDocSearch(query);
        seen.push({ query, keys: search.hits?.map((hit) => hit.key), loading: search.loading });
        return search;
      },
      { wrapper, initialProps: { query: "onb" } },
    );
    await act(seed);
    await waitFor(() => expect(result.current.loading).toBe(false));

    rerender({ query: "doc-9" });
    await waitFor(() => expect(result.current.hits?.map((hit) => hit.key)).toEqual(["DOC-9"]));

    expect(seen.find((entry) => entry.query === "doc-9")).toEqual({
      query: "doc-9",
      keys: ["DOC-1"],
      loading: true,
    });
  });
});
