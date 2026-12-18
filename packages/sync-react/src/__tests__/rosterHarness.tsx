// A replica seeded with one workspace for the Workspace page, Team overview and audience tests:
// Niway with three teams, six people (one suspended, one removed) and the rosters in `ws`.
import { act } from "@testing-library/react";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { SyncContextProvider } from "../index";

export const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

export const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown>,
): LocalRow => ({ table, id, scopeKey, rev: 1, data: { id, ...data } });

/** People: CS owner, AR admin, LM member, SP member, MV suspended, GH removed. Teams: CORE, WEB, OPS. */
export const ROSTER_ROWS: LocalRow[] = [
  row("workspaces", "W", "ws", { name: "Niway", description: "Product and platform for Rumik." }),
  row("members", "CS", "ws", { displayName: "Cristian S.", role: "owner", status: "active" }),
  row("members", "AR", "ws", { displayName: "Ana R.", role: "admin", status: "active" }),
  row("members", "LM", "ws", { displayName: "Luis M.", role: "member", status: "active" }),
  row("members", "SP", "ws", { displayName: "Sofía P.", role: "member", status: "active" }),
  row("members", "MV", "ws", { displayName: "Marta V.", role: "member", status: "suspended" }),
  row("members", "GH", "ws", { displayName: "Gone H.", role: "member", status: "removed" }),
  row("teams", "T1", "ws", { key: "CORE", name: "Core", description: "Sync engine and Convex." }),
  row("teams", "T2", "ws", { key: "WEB", name: "Web" }),
  row("teams", "T3", "ws", { key: "OPS", name: "Ops" }),
  row("teams", "T4", "ws", { key: "OLD", name: "Old", archivedAt: 5 }),
  row("teamMembers", "tm1", "ws", { teamId: "T1", memberId: "CS", role: "member" }),
  row("teamMembers", "tm2", "ws", { teamId: "T1", memberId: "AR", role: "lead" }),
  row("teamMembers", "tm3", "ws", { teamId: "T1", memberId: "LM", role: "member" }),
  row("teamMembers", "tm4", "ws", { teamId: "T1", memberId: "SP", role: "member" }),
  row("teamMembers", "tm5", "ws", { teamId: "T1", memberId: "MV", role: "member" }),
  row("teamMembers", "tm6", "ws", { teamId: "T2", memberId: "LM", role: "lead" }),
  row("teamMembers", "tm7", "ws", { teamId: "T2", memberId: "AR", role: "member" }),
  // A person who left WEB: the archived row is not a member.
  row("teamMembers", "tm8", "ws", { teamId: "T2", memberId: "SP", role: "member", archivedAt: 9 }),
  row("teamMembers", "tm9", "ws", { teamId: "T3", memberId: "SP", role: "lead" }),
  // A removed person's leftover row never counts.
  row("teamMembers", "tm10", "ws", { teamId: "T1", memberId: "GH", role: "member" }),
];

export type Seed = {
  /** The viewer's member id; their `user:` scope is warm. */
  viewer?: string;
  /** The team ids whose scope is warm (the teams the viewer belongs to). */
  teams?: string[];
  /** Scopes that are warm but have no cursor yet. */
  notReady?: string[];
  extra?: LocalRow[];
};

export function harness(seed: Seed = {}) {
  const viewer = seed.viewer ?? "CS";
  const teamScopes = (seed.teams ?? ["T1"]).map((id) => `team:${id}`);
  const scopes = ["ws", `user:${viewer}`, ...teamScopes];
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
  const seedStore = async () => {
    await store.setAccessState({ accessVersion: 1, scopes });
    await store.applyBatch({ upserts: [...ROSTER_ROWS, ...(seed.extra ?? [])], deletes: [] });
    for (const scope of scopes.filter((entry) => !(seed.notReady ?? []).includes(entry))) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
    }
    listeners.forEach((listener) => listener());
  };
  return { wrapper, seedStore };
}

export async function settle() {
  for (let round = 0; round < 5; round += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

export async function until(check: () => void) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      check();
      return;
    } catch {
      await settle();
    }
  }
  check();
}
