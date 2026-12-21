import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { SyncContextProvider, useMemberPrefs } from "../index";

type Seed = { prefs?: Record<string, unknown> };

function harness(seed: Seed = {}) {
  const store = new MemoryLocalStore();
  const writes: { fn: string; args: Record<string, unknown>; scopeKey: string }[] = [];
  let opCounter = 0;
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
    write: async (input: {
      fn: string;
      args: Record<string, unknown>;
      scopeKey: string;
      operationId?: string;
      optimistic?: LocalRow;
    }) => {
      opCounter += 1;
      const operationId = input.operationId ?? `op-${opCounter}`;
      writes.push({ fn: input.fn, args: { ...input.args, operationId }, scopeKey: input.scopeKey });
      await store.enqueue(
        {
          operationId,
          fn: input.fn,
          args: { ...input.args, operationId },
          scopeKey: input.scopeKey,
          createdAt: 0,
          attempts: 0,
        },
        input.optimistic,
      );
      listeners.forEach((listener) => listener());
    },
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  const row = (table: string, id: string, scopeKey: string, data: Record<string, unknown>) => ({
    table,
    id,
    scopeKey,
    rev: 1,
    data: { id, ...data },
  });
  const scopes = ["ws", "user:M", "team:T"];
  const seedStore = async () => {
    await store.setAccessState({ accessVersion: 1, scopes });
    await store.applyBatch({
      upserts: [
        row("workspaces", "W", "ws", { issuePrefix: "RMK", timezone: "UTC" }),
        row("memberPrefs", "M", "user:M", { memberId: "M", ...seed.prefs }),
        ...scopes.map((scope) => row("syncSchema", scope, scope, { tables: ["memberPrefs"] })),
      ],
      deletes: [],
    });
    for (const scope of scopes) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
    }
    listeners.forEach((listener) => listener());
  };
  return { store, writes, wrapper, seedStore };
}

describe("useMemberPrefs pins and defaults", () => {
  it("reads pins and per-team default views from the replica", async () => {
    const job = harness({
      prefs: {
        pins: [
          { kind: "team", teamId: "T" },
          { kind: "preset", id: "today" },
        ],
        defaultViewsByTeam: { T: { kind: "view", id: "v1" } },
      },
    });
    await job.seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper: job.wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.pins).toEqual([
      { kind: "team", teamId: "T" },
      { kind: "preset", id: "today" },
    ]);
    expect(result.current.defaultViewsByTeam).toEqual({ T: { kind: "view", id: "v1" } });
  });

  it("toggles a pin on and off by pinIdOf, deduplicating equal refs", async () => {
    const job = harness({
      prefs: {
        pins: [
          { kind: "team", teamId: "T" },
          { kind: "team", teamId: "T" },
          { kind: "preset", id: "active", teamId: "T" },
        ],
      },
    });
    await job.seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper: job.wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    // Reading deduplicates a corrupt stored list so the whole-list write stays valid.
    expect(result.current.pins).toHaveLength(2);

    await act(async () => {
      await result.current.togglePin({ kind: "team", teamId: "U" });
    });
    expect(job.writes[0]).toMatchObject({
      fn: "memberPrefs:updateMemberPrefs",
      scopeKey: "user:M",
    });
    expect(job.writes[0]?.args).toMatchObject({
      pins: [
        { kind: "team", teamId: "T" },
        { kind: "preset", id: "active", teamId: "T" },
        { kind: "team", teamId: "U" },
      ],
    });
    expect((await job.store.getRow("memberPrefs", "M"))?.data.pins).toEqual(
      job.writes[0]?.args.pins,
    );

    await waitFor(() =>
      expect(result.current.pins.some((pin) => pin.kind === "team" && pin.teamId === "U")).toBe(
        true,
      ),
    );
    await act(async () => {
      await result.current.togglePin({ kind: "team", teamId: "U" });
    });
    expect(job.writes[1]?.args.pins).toEqual([
      { kind: "team", teamId: "T" },
      { kind: "preset", id: "active", teamId: "T" },
    ]);
  });

  it("refuses a 51st pin before queueing anything", async () => {
    const pins = Array.from({ length: 50 }, (_, index) => ({
      kind: "view" as const,
      id: `v${index}`,
    }));
    const job = harness({ prefs: { pins } });
    await job.seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper: job.wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await expect(result.current.togglePin({ kind: "view", id: "new" })).rejects.toThrow(/50/);
    expect(job.writes).toHaveLength(0);
  });

  it("removes a pin by pinId and skips an unknown one", async () => {
    const job = harness({
      prefs: {
        pins: [
          { kind: "view", id: "v1" },
          { kind: "team", teamId: "T" },
        ],
      },
    });
    await job.seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper: job.wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.removePin("team:T");
    });
    expect(job.writes[0]?.args.pins).toEqual([{ kind: "view", id: "v1" }]);
    await act(async () => {
      await result.current.removePin("team:missing");
    });
    expect(job.writes).toHaveLength(1);
  });

  it("merges a default view by team key and removes it with null", async () => {
    const job = harness({
      prefs: {
        defaultViewsByTeam: {
          T: { kind: "preset", id: "active", teamId: "T" },
          U: { kind: "view", id: "other" },
        },
      },
    });
    await job.seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper: job.wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.setTeamDefaultView("T", { kind: "view", id: "v1" });
    });
    expect(job.writes[0]?.args).toMatchObject({
      defaultViewsByTeam: { T: { kind: "view", id: "v1" } },
    });
    expect((await job.store.getRow("memberPrefs", "M"))?.data.defaultViewsByTeam).toEqual({
      T: { kind: "view", id: "v1" },
      U: { kind: "view", id: "other" },
    });
    await act(async () => {
      await result.current.setTeamDefaultView("T", null);
    });
    expect(job.writes[1]?.args).toMatchObject({ defaultViewsByTeam: { T: null } });
    expect((await job.store.getRow("memberPrefs", "M"))?.data.defaultViewsByTeam).toEqual({
      U: { kind: "view", id: "other" },
    });
  });

  it("refuses a preset that names another team and sends nothing", async () => {
    const job = harness();
    await job.seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper: job.wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await expect(
      result.current.setTeamDefaultView("T", { kind: "preset", id: "active", teamId: "U" }),
    ).rejects.toThrow(/another team/);
    expect(job.writes).toHaveLength(0);
  });

  it("serializes overlapping pin writes without resurrecting a removed pin", async () => {
    const job = harness({
      prefs: {
        pins: [
          { kind: "view", id: "a" },
          { kind: "view", id: "b" },
        ],
      },
    });
    await job.seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper: job.wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await Promise.all([result.current.removePin("view:a"), result.current.removePin("view:b")]);
    });
    expect(job.writes).toHaveLength(2);
    expect(job.writes[0]?.args.pins).toEqual([{ kind: "view", id: "b" }]);
    expect(job.writes[1]?.args.pins).toEqual([]);
    expect((await job.store.getRow("memberPrefs", "M"))?.data.pins).toEqual([]);
  });
});
