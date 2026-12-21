import { useCallback } from "react";
import { newLogicalId } from "@rumik/domain/scope";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import {
  defaultViewRefSchema,
  isValidTimeZone,
  MAX_PINS,
  pinRefSchema,
  resolveTimeZone,
} from "@rumik/domain/views";
import type { DefaultViewRef, IsoWeekday, PinRef } from "@rumik/domain/views";
import { useReplicaSnapshot, useSyncEngine } from "./hooks";
import { pinIdOf } from "./home-pins";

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
      pins: PinRef[];
      defaultViewsByTeam: Record<string, DefaultViewRef>;
      /** The stored row, for the optimistic write; `null` while the member has none. */
      row: LocalRow | null;
    };

const str = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

function parsePins(raw: unknown): PinRef[] {
  const pins: PinRef[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    const parsed = pinRefSchema.safeParse(entry);
    if (!parsed.success) continue;
    const id = pinIdOf(parsed.data);
    if (seen.has(id)) continue;
    seen.add(id);
    pins.push(parsed.data);
  }
  return pins;
}

function parseDefaults(raw: unknown): Record<string, DefaultViewRef> {
  const defaults: Record<string, DefaultViewRef> = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return defaults;
  for (const [teamId, value] of Object.entries(raw)) {
    const parsed = defaultViewRefSchema.safeParse(value);
    if (parsed.success) defaults[teamId] = parsed.data;
  }
  return defaults;
}

const uniquePins = (pins: readonly PinRef[]): PinRef[] => {
  const seen = new Set<string>();
  return pins.filter((ref) => {
    const id = pinIdOf(ref);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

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
    pins: parsePins(row?.data.pins),
    defaultViewsByTeam: parseDefaults(row?.data.defaultViewsByTeam),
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
  /** The member's readable pins, in stored order. */
  pins: PinRef[];
  /** The member's default view per team id; a missing key means All issues. */
  defaultViewsByTeam: Record<string, DefaultViewRef>;
  /** An IANA name to store, or `null` to fall back to the workspace's zone. */
  setTimezone(zone: string | null): Promise<void>;
  /** 1 Monday to 7 Sunday; `null` returns to the Monday default. */
  setWeekStartsOn(day: IsoWeekday | null): Promise<void>;
  /** Pins the ref, or unpins it when the same `pinIdOf` is already pinned. */
  togglePin(ref: PinRef): Promise<void>;
  /** Removes the pin with this `pinIdOf` id. */
  removePin(pinId: string): Promise<void>;
  /** Sets this team's default view, or clears it with `null`. */
  setTeamDefaultView(teamId: string, ref: DefaultViewRef | null): Promise<void>;
};

type PrefsPatch = {
  timezone?: string | null;
  weekStartsOn?: number | null;
  pins?: PinRef[];
  defaultViewsByTeam?: Record<string, DefaultViewRef | null>;
};

const PREFS_TABLES = ["$access", "$cursors", "workspaces", "memberPrefs"] as const;

/** One queue per store and user scope: two writes for the same member run in order. */
const prefsWriteQueues = new WeakMap<ILocalStore, Map<string, Promise<unknown>>>();

function enqueuePrefsWrite<T>(store: ILocalStore, key: string, task: () => Promise<T>): Promise<T> {
  let queue = prefsWriteQueues.get(store);
  if (queue === undefined) {
    queue = new Map();
    prefsWriteQueues.set(store, queue);
  }
  const previous = queue.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(task);
  queue.set(key, result);
  const clear = () => {
    if (queue.get(key) === result) queue.delete(key);
  };
  result.then(clear, clear);
  return result;
}

/** The member's zone and week start, with writers that go through `memberPrefs:updateMemberPrefs`. */
export function useMemberPrefs(): MemberPrefs {
  const { engine, store } = useSyncEngine();
  const snapshot = useReplicaSnapshot("prefs", readPrefsSnapshot, PREFS_TABLES);

  const enqueue = useCallback(
    (
      build: (current: {
        row: LocalRow | null;
        pins: PinRef[];
        defaults: Record<string, DefaultViewRef>;
      }) => PrefsPatch | null,
    ): Promise<void> => {
      if (snapshot === undefined || !snapshot.ready) {
        return Promise.reject(
          new Error("Your preferences are still loading. Try again in a moment."),
        );
      }
      const { workspaceId, memberId, userScope } = snapshot;
      return enqueuePrefsWrite(store, userScope, async () => {
        // Read the latest row (including an earlier queued optimistic write) so whole-list pins
        // and merged defaults never overwrite a sibling action from the same render.
        const row = await store.getRow("memberPrefs", memberId);
        const current = {
          row,
          pins: parsePins(row?.data.pins),
          defaults: parseDefaults(row?.data.defaultViewsByTeam),
        };
        const patch = build(current);
        if (patch === null) return;
        const operationId = newLogicalId();
        const data: Record<string, unknown> = {
          ...(row?.data ?? { id: memberId, memberId, scopeKey: userScope, rev: 0 }),
        };
        const args: Record<string, unknown> = { workspaceId, operationId };
        if ("timezone" in patch) {
          args.timezone = patch.timezone;
          if (patch.timezone === null) delete data.timezone;
          else if (patch.timezone !== undefined) data.timezone = patch.timezone;
        }
        if ("weekStartsOn" in patch) {
          args.weekStartsOn = patch.weekStartsOn;
          if (patch.weekStartsOn === null) delete data.weekStartsOn;
          else if (patch.weekStartsOn !== undefined) data.weekStartsOn = patch.weekStartsOn;
        }
        if (patch.pins !== undefined) {
          args.pins = patch.pins;
          data.pins = patch.pins;
        }
        if (patch.defaultViewsByTeam !== undefined) {
          args.defaultViewsByTeam = patch.defaultViewsByTeam;
          const merged = { ...current.defaults };
          for (const [teamId, value] of Object.entries(patch.defaultViewsByTeam)) {
            if (value === null) delete merged[teamId];
            else merged[teamId] = value;
          }
          data.defaultViewsByTeam = merged;
        }
        await engine.write({
          fn: UPDATE_PREFS_FN,
          args,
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
      });
    },
    [engine, snapshot, store],
  );

  const write = useCallback((patch: PrefsPatch) => enqueue(() => patch), [enqueue]);

  const ready = snapshot?.ready === true;
  const timezone = snapshot?.ready ? (snapshot.timezone ?? undefined) : undefined;
  const workspaceTimezone = snapshot?.ready ? snapshot.workspaceTimezone : null;
  const effectiveZone = resolveTimeZone([timezone, workspaceTimezone]);
  const pins = snapshot?.ready === true ? snapshot.pins : [];
  const defaultViewsByTeam = snapshot?.ready === true ? snapshot.defaultViewsByTeam : {};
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
    pins,
    defaultViewsByTeam,
    setTimezone: async (zone) => {
      if (zone !== null && !isValidTimeZone(zone)) {
        throw new Error(`"${zone}" is not a time zone this device knows.`);
      }
      await write({ timezone: zone });
    },
    setWeekStartsOn: (day) => write({ weekStartsOn: day }),
    togglePin: (ref) => {
      const parsed = pinRefSchema.safeParse(ref);
      if (!parsed.success) return Promise.reject(new Error("That pin is not valid."));
      return enqueue(({ pins: stored }) => {
        const current = uniquePins(stored);
        const id = pinIdOf(parsed.data);
        if (current.some((pin) => pinIdOf(pin) === id)) {
          return { pins: current.filter((pin) => pinIdOf(pin) !== id) };
        }
        if (current.length >= MAX_PINS) {
          throw new Error(`You can pin up to ${MAX_PINS} items.`);
        }
        return { pins: [...current, parsed.data] };
      });
    },
    removePin: (pinId) =>
      enqueue(({ pins: stored }) => {
        const current = uniquePins(stored);
        const next = current.filter((pin) => pinIdOf(pin) !== pinId);
        if (next.length === current.length) return null;
        return { pins: next };
      }),
    setTeamDefaultView: (teamId, ref) => {
      if (teamId === "") return Promise.reject(new Error("A team id is required."));
      if (ref !== null) {
        const parsed = defaultViewRefSchema.safeParse(ref);
        if (!parsed.success) return Promise.reject(new Error("That default view is not valid."));
        if (
          parsed.data.kind === "preset" &&
          parsed.data.teamId !== undefined &&
          parsed.data.teamId !== teamId
        ) {
          return Promise.reject(new Error("A default preset names another team."));
        }
      }
      return enqueue(() => ({ defaultViewsByTeam: { [teamId]: ref } }));
    },
  };
}
