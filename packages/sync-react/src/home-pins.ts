// The member's pins for Home's panel: `memberPrefs.pins` read from the replica, resolved to a label
// and hidden (never removed) while their target is unreadable (views.md, "A pin or default whose
// target is unreadable is hidden"). Nothing here asks the server.
import { useMemo } from "react";
import type { ILocalStore } from "@rumik/domain/repositories";
import { isRefReadable, pinRefSchema, type PinRef } from "@rumik/domain/views";
import { useReplicaSnapshot } from "./hooks";

/** A pin the panel lists: a stable id, the words on the row and the ref the app opens. */
export type HomePin = {
  id: string;
  label: string;
  ref: PinRef;
  /**
   * The teams the pin can open in, in order: its team, a shared view's team, or the teams a private
   * view's filters name. Empty when the pin fits any team (a private view with no team filter, a
   * personal preset).
   */
  teamIds: string[];
};

type PinsSnapshot = {
  pins: PinRef[];
  viewNames: Record<string, string>;
  /** The teams a view opens in: its own team when shared, else the teams its filters name. */
  viewTeams: Record<string, string[]>;
  teamNames: Record<string, string>;
  warmTeamIds: string[];
};

/** The panel's words for the built-in presets a pin can name. */
export const PRESET_PIN_LABELS: Record<string, string> = {
  "all-issues": "All issues",
  active: "Active",
  "needs-attention": "Needs attention",
  "agent-leases": "Ready for agents",
  "my-active-work": "My active work",
  today: "Today",
  "this-week": "This week",
};

const PIN_TABLES = ["$access", "$cursors", "memberPrefs", "views", "teams"] as const;

/** The id of a pin, equal for equal refs: it keys the panel row and picks the selected one. */
export function pinIdOf(ref: PinRef): string {
  switch (ref.kind) {
    case "view":
      return `view:${ref.id}`;
    case "team":
      return `team:${ref.teamId}`;
    case "preset":
      return ref.teamId === undefined ? `preset:${ref.id}` : `preset:${ref.id}:${ref.teamId}`;
  }
}

function viewTeamIdsOf(data: Record<string, unknown>): string[] {
  if (typeof data.teamId === "string") return [data.teamId];
  const filters = data.filters as { teams?: unknown } | null | undefined;
  const teams = filters?.teams;
  return Array.isArray(teams) ? teams.filter((id): id is string => typeof id === "string") : [];
}

export async function readPinsSnapshot(store: ILocalStore): Promise<PinsSnapshot | undefined> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return undefined;
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  if (userScope === undefined || cursors[userScope] === undefined) return undefined;
  const memberId = userScope.slice("user:".length);
  const [prefs, views, teams] = await Promise.all([
    store.getRow("memberPrefs", memberId),
    store.listRows("views"),
    store.listRows("teams", { scopeKey: "ws" }),
  ]);
  const raw = prefs?.data.pins;
  const pins: PinRef[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const parsed = pinRefSchema.safeParse(entry);
    if (parsed.success) pins.push(parsed.data);
  }
  const viewNames: Record<string, string> = {};
  const viewTeams: Record<string, string[]> = {};
  for (const row of views) {
    if (row.data.archivedAt !== undefined) continue;
    viewNames[row.id] = typeof row.data.name === "string" ? row.data.name : "";
    viewTeams[row.id] = viewTeamIdsOf(row.data);
  }
  const teamNames: Record<string, string> = {};
  for (const row of teams) {
    if (row.data.archivedAt !== undefined) continue;
    teamNames[row.id] = typeof row.data.name === "string" ? row.data.name : "";
  }
  return {
    pins,
    viewNames,
    viewTeams,
    teamNames,
    warmTeamIds: access.scopes
      .filter((scope) => scope.startsWith("team:"))
      .map((scope) => scope.slice("team:".length)),
  };
}

/** The pins that can be opened, in the order the member keeps them, with their labels. */
export function resolvePins(
  snapshot: PinsSnapshot,
  isAdminOnWeb: boolean,
  presetLabels: Readonly<Record<string, string>> = PRESET_PIN_LABELS,
): HomePin[] {
  const readable = {
    viewIds: new Set(Object.keys(snapshot.viewNames)),
    warmTeamIds: new Set(snapshot.warmTeamIds),
    isAdminOnWeb,
  };
  const resolved: HomePin[] = [];
  for (const ref of snapshot.pins) {
    if (!isRefReadable(ref, readable)) continue;
    const teamName = (id: string) => snapshot.teamNames[id] ?? "";
    let label: string;
    if (ref.kind === "view") label = snapshot.viewNames[ref.id] ?? "";
    else if (ref.kind === "team") label = teamName(ref.teamId);
    else {
      const preset = presetLabels[ref.id] ?? ref.id;
      label = ref.teamId === undefined ? preset : `${teamName(ref.teamId)} · ${preset}`;
    }
    if (label === "") continue;
    const teamIds =
      ref.kind === "view"
        ? (snapshot.viewTeams[ref.id] ?? [])
        : ref.kind === "team"
          ? [ref.teamId]
          : ref.teamId === undefined
            ? []
            : [ref.teamId];
    resolved.push({ id: pinIdOf(ref), label, ref, teamIds });
  }
  return resolved;
}

/**
 * The member's pins for Home's panel. Empty until the replica holds the member's scope. Pass
 * `isAdminOnWeb` on the web for an owner or admin, who reads any team without a warm scope, and a
 * stable `presetLabels` to name the built-in presets in another language.
 */
export function useHomePins(
  options: { isAdminOnWeb?: boolean; presetLabels?: Readonly<Record<string, string>> } = {},
): HomePin[] {
  const snapshot = useReplicaSnapshot("home-pins", readPinsSnapshot, PIN_TABLES);
  const isAdminOnWeb = options.isAdminOnWeb === true;
  const { presetLabels } = options;
  return useMemo(
    () => (snapshot === undefined ? [] : resolvePins(snapshot, isAdminOnWeb, presetLabels)),
    [snapshot, isAdminOnWeb, presetLabels],
  );
}
