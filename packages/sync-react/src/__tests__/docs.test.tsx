import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import {
  SyncContextProvider,
  useDocOwnerNames,
  useDocSearch,
  useDocsExplorer,
  useRecentDocs,
  useRecentIssues,
} from "../index";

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
  return { wrapper, seed, put, store };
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

  it("orders the docs of a folder by last edit when asked, and follows a change of sort", async () => {
    const { wrapper, seed, put } = harness();
    const { result, rerender } = renderHook(
      ({ sort }: { sort: "name" | "updated" }) => useDocsExplorer({ sort }),
      { wrapper, initialProps: { sort: "name" } },
    );
    await act(seed);
    await waitFor(() => expect(result.current.state).toBe("ready"));
    await act(() =>
      put("docs", "d4", "ws", {
        number: 4,
        title: "Zebra",
        status: "draft",
        folderId: "f1",
        ownerMemberId: "M",
        tags: [],
        updatedAt: 50,
      }),
    );
    const handbook = () => {
      if (result.current.state !== "ready") return [];
      const folder = result.current.sections[0]?.nodes[0];
      return folder?.kind === "folder" ? folder.children.map((node) => node.label) : [];
    };
    await waitFor(() => expect(handbook()).toEqual(["Onboarding guide", "Zebra"]));
    rerender({ sort: "updated" });
    expect(handbook()).toEqual(["Zebra", "Onboarding guide"]);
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

describe("what the Docs home reads", () => {
  it("is not complete until every warm scope has a cursor", async () => {
    const { wrapper, seed, store } = harness({ ready: ["ws", "user:M", "team:T"] });
    const { result } = renderHook(() => useDocsExplorer(), { wrapper });
    await act(seed);
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current).toMatchObject({ complete: false });
    await act(async () => {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "team:U", seq: 1 } });
      await seed();
    });
    await waitFor(() => expect(result.current).toMatchObject({ complete: true }));
  });

  it.each([
    ["an unrelated team is still downloading", ["ws", "user:M", "team:T"], true],
    ["its own team is still downloading", ["ws", "user:M", "team:U"], false],
  ])("on a team's Docs, when %s, complete says so", async (_, ready, complete) => {
    const { wrapper, seed } = harness({ ready });
    const { result } = renderHook(() => useDocsExplorer({ teamId: "T" }), { wrapper });
    await act(seed);
    await waitFor(() => expect(result.current).toMatchObject({ state: "ready", complete }));
  });

  it("tells a replica not read yet from one that has not downloaded the docs", async () => {
    const { wrapper, seed } = harness({ ready: ["team:T"] });
    const { result } = renderHook(() => useDocsExplorer(), { wrapper });
    expect(result.current).toEqual({ state: "syncing", unread: true });
    await act(seed);
    await waitFor(() => expect(result.current).toEqual({ state: "syncing" }));
  });

  it("reads no member while nothing is listed under the team", async () => {
    const context = harness();
    const getRows = vi.spyOn(context.store, "getRows");
    const { result } = renderHook(
      () => {
        const explorer = useDocsExplorer();
        return { explorer, names: useDocOwnerNames(explorer) };
      },
      { wrapper: context.wrapper },
    );
    await act(context.seed);
    await waitFor(() => expect(result.current.explorer.state).toBe("ready"));
    expect(result.current.names).toBeUndefined();
    expect(getRows).not.toHaveBeenCalled();
  });

  it("keeps the names it has while it reads a new owner", async () => {
    const context = harness();
    const seen: (Record<string, string> | undefined)[] = [];
    const { result } = renderHook(
      () => {
        const names = useDocOwnerNames(useDocsExplorer());
        seen.push(names);
        return names;
      },
      { wrapper: context.wrapper },
    );
    await act(context.seed);
    const publish = (number: number, ownerMemberId: string) =>
      context.put("docs", `d${number}`, "ws", {
        number,
        title: `Theirs ${number}`,
        ownerMemberId,
        publishedAt: number,
      });
    await act(async () => {
      await context.put("members", "O", "ws", { displayName: "Lina Mora" });
      await context.put("members", "P", "ws", { displayName: "Grace Hopper" });
      await publish(7, "O");
      for (const number of [10, 11, 12]) {
        await context.put("docs", `d${number}`, "ws", {
          number,
          title: `Mine ${number}`,
          ownerMemberId: "M",
          updatedAt: number,
        });
      }
    });
    await waitFor(() => expect(result.current).toEqual({ O: "Lina Mora" }));

    const before = seen.length;
    await act(() => publish(8, "P"));
    await waitFor(() => expect(result.current).toEqual({ O: "Lina Mora", P: "Grace Hopper" }));
    expect(seen.slice(before)).not.toContain(undefined);
  });

  it("names only the owners of the docs listed under the team, without reading the members table", async () => {
    const context = harness();
    const listRows = vi.spyOn(context.store, "listRows");
    const { result } = renderHook(() => useDocOwnerNames(useDocsExplorer()), {
      wrapper: context.wrapper,
    });
    await act(context.seed);
    await act(async () => {
      await context.put("members", "O", "ws", { displayName: "Lina Mora" });
      await context.put("members", "Z", "ws", { displayName: "Not Listed" });
      await context.put("docs", "d7", "ws", {
        number: 7,
        title: "Launch",
        ownerMemberId: "O",
        publishedAt: 5,
      });
      // Three newer edits take the cards, so the published doc is listed under the team.
      for (const number of [10, 11, 12]) {
        await context.put("docs", `d${number}`, "ws", {
          number,
          title: `Mine ${number}`,
          ownerMemberId: "M",
          updatedAt: number,
        });
      }
    });
    await waitFor(() => expect(result.current).toEqual({ O: "Lina Mora" }));
    expect(listRows.mock.calls.map(([table]) => table)).not.toContain("members");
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
        {
          id: "d9",
          number: 9,
          key: "DOC-9",
          title: "Ops policy",
          scopeKey: "team:X",
          path: "Shared with me",
          shared: true,
          matchedByKey: true,
        },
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

describe("useDocSearch hits", () => {
  const search = async (query: string) => {
    const context = harness();
    const { result } = renderHook(() => useDocSearch(query), { wrapper: context.wrapper });
    await act(context.seed);
    return { ...context, result };
  };

  it("carries the folder and the path of an own doc, matched by its title", async () => {
    const { result } = await search("onboard");
    await waitFor(() =>
      expect(result.current.hits).toEqual([
        {
          id: "d1",
          number: 1,
          key: "DOC-1",
          title: "Onboarding guide",
          scopeKey: "ws",
          folderId: "f1",
          path: "Workspace / Handbook",
          shared: false,
          matchedByKey: false,
        },
      ]),
    );
  });

  it("names the team or Private for a doc with no folder", async () => {
    const { result } = await search("web run");
    await waitFor(() => expect(result.current.hits?.map((hit) => hit.path)).toEqual(["Web"]));
    const mine = await search("private notes");
    await waitFor(() =>
      expect(mine.result.current.hits?.map((hit) => hit.path)).toEqual(["Private"]),
    );
  });

  it("finds a shared doc by the starts of its words, in any order, case and accents", async () => {
    const { result } = await search("PÓL óps");
    await waitFor(() =>
      expect(result.current.hits).toEqual([
        expect.objectContaining({ id: "d9", path: "Shared with me", matchedByKey: false }),
      ]),
    );
  });

  it("does not find a shared doc by the middle of a word", async () => {
    const { result } = await search("olic");
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hits).toEqual([]);
  });

  it("never lists an archived own doc as shared", async () => {
    const { result, put } = await search("runbook");
    await act(() =>
      put("docGrants", "g2", "team:U", {
        docId: "d2",
        sourceTeamId: "T",
        granteeTeamId: "U",
        role: "view",
        docNumber: 2,
        docTitle: "Web runbook",
        docStatus: "draft",
      }),
    );
    await act(() =>
      put("docs", "d2", "team:T", { number: 2, title: "Web runbook", archivedAt: 5 }),
    );
    await waitFor(() => expect(result.current.hits).toEqual([]));
  });

  it("does not list the docs table for a plain title query", async () => {
    const context = harness();
    const listRows = vi.spyOn(context.store, "listRows");
    const { result } = renderHook(() => useDocSearch("onboard"), { wrapper: context.wrapper });
    await act(context.seed);
    await waitFor(() => expect(result.current.hits?.map((hit) => hit.id)).toEqual(["d1"]));
    expect(listRows.mock.calls.map(([table]) => table)).not.toContain("docs");
  });

  it("reads no teams or folders when no own hit has a path that needs them", async () => {
    const context = harness();
    const listRows = vi.spyOn(context.store, "listRows");
    const { result } = renderHook(() => useDocSearch("private"), { wrapper: context.wrapper });
    await act(context.seed);
    await waitFor(() => expect(result.current.hits?.map((hit) => hit.path)).toEqual(["Private"]));
    const tables = listRows.mock.calls.map(([table]) => table);
    expect(tables).not.toContain("teams");
    expect(tables).not.toContain("docFolders");
  });

  it("lists an own doc once, not as shared, when a grant names it too", async () => {
    const { result, put } = await search("runbook");
    await act(() =>
      put("docGrants", "g2", "team:U", {
        docId: "d2",
        sourceTeamId: "T",
        granteeTeamId: "U",
        role: "view",
        docNumber: 2,
        docTitle: "Web runbook",
        docStatus: "draft",
      }),
    );
    await waitFor(() =>
      expect(result.current.hits?.map((hit) => [hit.id, hit.shared])).toEqual([["d2", false]]),
    );
  });
});

describe("useRecentDocs", () => {
  it("lists the latest updated live docs with their path, private ones flagged", async () => {
    const context = harness({ ready: ["ws", "user:M"] });
    const { result } = renderHook(() => useRecentDocs(2), { wrapper: context.wrapper });
    await act(context.seed);
    await act(() =>
      context.put("docs", "d3", "user:M", { number: 3, title: "Private notes", updatedAt: 30 }),
    );
    await act(() =>
      context.put("docs", "d2", "team:T", { number: 2, title: "Web runbook", updatedAt: 20 }),
    );
    await act(() =>
      context.put("docs", "d5", "ws", { number: 5, title: "Old", updatedAt: 99, archivedAt: 1 }),
    );
    await waitFor(() =>
      expect(result.current?.map((doc) => [doc.id, doc.path, doc.private])).toEqual([
        ["d3", "Private", true],
        ["d2", "Web", false],
      ]),
    );
  });
});

describe("useRecentIssues", () => {
  it("lists the latest updated live issues of every scope, with no team needed", async () => {
    const context = harness();
    const { result } = renderHook(() => useRecentIssues(2), { wrapper: context.wrapper });
    await act(context.seed);
    await waitFor(() => expect(result.current).toEqual([]));
    await act(() => context.put("issues", "i1", "team:T", { title: "a", updatedAt: 1 }));
    await act(() => context.put("issues", "i2", "user:M", { title: "b", updatedAt: 9 }));
    await act(() => context.put("issues", "i3", "team:U", { title: "c", updatedAt: 5 }));
    await act(() =>
      context.put("issues", "i4", "team:U", { title: "d", updatedAt: 99, archivedAt: 1 }),
    );
    await waitFor(() => expect(result.current?.map((issue) => issue.id)).toEqual(["i2", "i3"]));
  });
});
