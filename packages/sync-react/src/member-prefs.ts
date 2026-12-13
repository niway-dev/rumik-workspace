import { useCallback } from "react";
import { newLogicalId } from "@rumik/domain/scope";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { isValidTimeZone, resolveTimeZone } from "@rumik/domain/views";
import type { IsoWeekday } from "@rumik/domain/views";
import { useReplicaSnapshot, useSyncEngine } from "./hooks";

const UPDATE_PREFS_FN = "memberPrefs:updateMemberPrefs";

/** The zone this device reports, or `null` when the runtime does not say. */
export function deviceTimeZone(): string | null {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && isValidTimeZone(zone) ? zone : null;
  } catch {
    return null;
  }
}

/** The notice for a stored zone this runtime rejects, or `null` when there is nothing to say. */
export function zoneNoticeOf(stored: string | null | undefined, effective: string): string | null {
  if (!stored || isValidTimeZone(stored)) return null;
  return `Your saved time zone "${stored}" is not available on this device, so Rumik uses ${effective}.`;
}

export const isWeekday = (value: unknown): value is IsoWeekday =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 7;

/** What the preferences screen and the day views read from the replica. */
export type PrefsSnapshot =
  | { ready: false }
  | {
      ready: true;
      workspaceId: string;
      memberId: string;
      userScope: string;
      workspaceTimezone: string | null;
      timezone: string | null;
      weekStartsOn: number | null;
      /** The stored row, for the optimistic write; `null` while the member has none. */
      row: LocalRow | null;
    };

const str = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

export async function readPrefsSnapshot(store: ILocalStore): Promise<PrefsSnapshot> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return { ready: false };
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  const isReady = (scope: string) => access.scopes.includes(scope) && cursors[scope] !== undefined;
  if (userScope === undefined || !isReady(userScope) || !isReady("ws")) return { ready: false };
  const memberId = userScope.slice("user:".length);
  const [workspaces, row] = await Promise.all([
    store.listRows("workspaces", { scopeKey: "ws" }),
    store.getRow("memberPrefs", memberId),
  ]);
  const workspace = workspaces[0];
  if (workspace === undefined) return { ready: false };
  const weekStartsOn = row?.data.weekStartsOn;
  return {
    ready: true,
    workspaceId: workspace.id,
    memberId,
    userScope,
    workspaceTimezone: str(workspace.data.timezone),
    timezone: str(row?.data.timezone),
    weekStartsOn: isWeekday(weekStartsOn) ? weekStartsOn : null,
    row,
  };
}

export type MemberPrefs = {
  /** The `ws` and `user:` scopes are downloaded: a missing value is "not set", not "not loaded". */
  ready: boolean;
  timezone: string | undefined;
  weekStartsOn: IsoWeekday | undefined;
  workspaceTimezone: string | null;
  /** The signed-in member's id, read from the `user:` scope; `null` until it is ready. */
  memberId: string | null;
  /** The zone Today uses: the member's, else the workspace's, else `UTC`. */
  effectiveZone: string;
  /** Set when the stored zone is not a name this device knows. */
  zoneNotice: string | null;
  /** An IANA name to store, or `null` to fall back to the workspace's zone. */
  setTimezone(zone: string | null): Promise<void>;
  /** 1 Monday to 7 Sunday; `null` returns to the Monday default. */
  setWeekStartsOn(day: IsoWeekday | null): Promise<void>;
};

const PREFS_TABLES = ["$access", "$cursors", "workspaces", "memberPrefs"] as const;

/** The member's zone and week start, with writers that go through `memberPrefs:updateMemberPrefs`. */
export function useMemberPrefs(): MemberPrefs {
  const { engine } = useSyncEngine();
  const snapshot = useReplicaSnapshot("prefs", readPrefsSnapshot, PREFS_TABLES);

  const write = useCallback(
    async (patch: { timezone?: string | null; weekStartsOn?: number | null }) => {
      if (snapshot === undefined || !snapshot.ready) {
        throw new Error("Your preferences are still loading. Try again in a moment.");
      }
      const operationId = newLogicalId();
      const { workspaceId, memberId, userScope, row } = snapshot;
      const data: Record<string, unknown> = {
        ...(row?.data ?? { id: memberId, memberId, scopeKey: userScope, rev: 0 }),
      };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete data[key];
        else data[key] = value;
      }
      await engine.write({
        fn: UPDATE_PREFS_FN,
        args: { workspaceId, operationId, ...patch },
        scopeKey: userScope,
        operationId,
        optimistic: {
          table: "memberPrefs",
          id: memberId,
          scopeKey: userScope,
          rev: row?.rev ?? 0,
          data,
        },
      });
    },
    [engine, snapshot],
  );

  const ready = snapshot?.ready === true;
  const timezone = snapshot?.ready ? (snapshot.timezone ?? undefined) : undefined;
  const workspaceTimezone = snapshot?.ready ? snapshot.workspaceTimezone : null;
  const effectiveZone = resolveTimeZone([timezone, workspaceTimezone]);
  return {
    ready,
    timezone,
    weekStartsOn: snapshot?.ready
      ? ((snapshot.weekStartsOn as IsoWeekday | null) ?? undefined)
      : undefined,
    workspaceTimezone,
    memberId: snapshot?.ready ? snapshot.memberId : null,
    effectiveZone,
    zoneNotice: zoneNoticeOf(timezone, effectiveZone),
    setTimezone: async (zone) => {
      if (zone !== null && !isValidTimeZone(zone)) {
        throw new Error(`"${zone}" is not a time zone this device knows.`);
      }
      await write({ timezone: zone });
    },
    setWeekStartsOn: (day) => write({ weekStartsOn: day }),
  };
}
