// Saved views on the replica: the list a team screen's switcher shows, the writers for a member's
// private views, and the context the shared evaluator needs. Nothing here makes a network request:
// `views` is a synced table, so the rows are already on the device.
import { useCallback, useMemo } from "react";
import { newLogicalId } from "@rumik/domain/scope";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import {
  leasesFromRows,
  parseViewFilters,
  viewAppliesToTeam,
  viewDisplaySchema,
} from "@rumik/domain/views";
import type {
  EvalContext,
  IsoWeekday,
  StatusCategory,
  ViewDisplay,
  ViewFiltersV1,
} from "@rumik/domain/views";
import { useReplicaRows, useReplicaSnapshot, useSyncEngine } from "./hooks";
import { readPrefsSnapshot, useMemberPrefs } from "./member-prefs";
import { useClock } from "./use-clock";

const CREATE_FN = "views:createView";
const UPDATE_FN = "views:updateView";
const ARCHIVE_FN = "views:archiveView";
const MOVE_FN = "views:moveView";

export const NEWER_VERSION_MESSAGE = "This view was made by a newer version and cannot be edited.";

/**
 * A view as a screen reads it. `state` is `newer` when its filters come from a newer build: the row
 * is kept and listed so the member can archive it, but it has no filters, shows no rows and cannot
 * be edited (AC6).
 */
export type SavedView = {
  id: string;
  name: string;
  scopeKey: string;
  /** Set for a view shared with a team; absent for a private one. */
  teamId: string | null;
  rev: number;
  state: "ok" | "newer";
  filters: ViewFiltersV1 | null;
  display: ViewDisplay | null;
  /** The member who created the view (`createdBy.kind === "member"`), when known. */
  createdByMemberId: string | null;
};

type ViewsSnapshot =
  | { ready: false }
  | {
      ready: true;
      workspaceId: string;
      userScope: string;
      memberId: string;
      /** Team scopes this member can read and write (their own warm teams). */
      writableTeamIds: string[];
      rows: LocalRow[];
    };

async function readViewsSnapshot(store: ILocalStore): Promise<ViewsSnapshot> {
  const [prefs, access] = await Promise.all([readPrefsSnapshot(store), store.getAccessState()]);
  if (!prefs.ready) return { ready: false };
  const rows = (await store.listRows("views")).filter((row) => row.data.archivedAt === undefined);
  const writableTeamIds = (access?.scopes ?? [])
    .filter((scope) => scope.startsWith("team:"))
    .map((scope) => scope.slice("team:".length));
  return {
    ready: true,
    workspaceId: prefs.workspaceId,
    userScope: prefs.userScope,
    memberId: prefs.memberId,
    writableTeamIds,
    rows,
  };
}

/** One row as a screen reads it, or `null` when this build cannot read it at all (and never will). */
export function toSavedView(row: LocalRow): SavedView | null {
  const { data } = row;
  const name = typeof data.name === "string" ? data.name : "";
  const createdBy = data.createdBy as { kind?: unknown; id?: unknown } | null | undefined;
  const createdByMemberId =
    createdBy?.kind === "member" && typeof createdBy.id === "string" ? createdBy.id : null;
  const base = {
    id: row.id,
    name,
    scopeKey: row.scopeKey,
    teamId: typeof data.teamId === "string" ? data.teamId : null,
    rev: row.rev,
    createdByMemberId,
  };
  const filters = parseViewFilters(data.filters);
  if (!filters.ok) {
    return filters.reason === "unsupported-version"
      ? { ...base, state: "newer", filters: null, display: null }
      : null;
  }
  const display = viewDisplaySchema.safeParse(data.display);
  if (!display.success) return null;
  return { ...base, state: "ok", filters: filters.filters, display: display.data };
}

export type TeamViews = {
  /** The `ws`, `user:` and team scopes are downloaded: an empty list is empty, not "not loaded". */
  ready: boolean;
  /** Private views and the team's shared ones that apply to this team, by name. */
  views: SavedView[];
  /** The team scope is warm: this member can write views shared with the team. */
  canWriteTeam: boolean;
  /** The signed-in member's id, from the `user:` scope. */
  memberId: string | null;
};

const NO_VIEWS: SavedView[] = [];
const VIEWS_TABLES = ["$access", "$cursors", "workspaces", "memberPrefs", "views"] as const;

/** The saved views a team screen lists: the member's own and the team's, never archived ones. */
export function useViews(teamId: string): TeamViews {
  const snapshot = useReplicaSnapshot("views", readViewsSnapshot, VIEWS_TABLES);
  const rows = snapshot?.ready === true ? snapshot.rows : undefined;
  const views = useMemo(() => {
    if (rows === undefined) return NO_VIEWS;
    return rows
      .flatMap((row) => {
        const view = toSavedView(row);
        if (view === null) return [];
        // A shared view of another team is not this team's; a private one is listed where its
        // filters can match. A newer-version one has no filters to judge, so it shows everywhere.
        if (view.teamId !== null) return view.teamId === teamId ? [view] : [];
        if (view.filters !== null && !viewAppliesToTeam(view.filters, teamId)) return [];
        return [view];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, teamId]);
  return {
    ready: rows !== undefined,
    views,
    canWriteTeam: snapshot?.ready === true && snapshot.writableTeamIds.includes(teamId),
    memberId: snapshot?.ready === true ? snapshot.memberId : null,
  };
}

export type CreateViewInput = {
  name: string;
  filters: ViewFiltersV1;
  display: ViewDisplay;
  /** When set, the view is shared with this team instead of kept in the member's own scope. */
  teamId?: string;
};

export type UpdateViewInput = {
  name?: string;
  filters?: ViewFiltersV1;
  display?: ViewDisplay;
};

export type ViewActions = {
  ready: boolean;
  /** Saves a view in the member's own scope, or in a team they can write, and returns its id. */
  createView(input: CreateViewInput): Promise<string>;
  renameView(viewId: string, name: string): Promise<void>;
  /** Updates the name, filters or display of a view the server lets this member edit. */
  updateView(viewId: string, patch: UpdateViewInput): Promise<void>;
  /** Moves a view between the member's own scope and a team they can write. */
  moveView(viewId: string, toScopeKey: string): Promise<void>;
  /** Deleting a view archives it; nothing is hard-deleted. */
  archiveView(viewId: string): Promise<void>;
};

/** The server's limit on a view name; checking it here keeps an over-long name out of the outbox. */
export const MAX_VIEW_NAME_LENGTH = 80;

const cleanName = (name: string): string => {
  const trimmed = name.trim();
  if (trimmed === "") throw new Error("Give the view a name.");
  if (trimmed.length > MAX_VIEW_NAME_LENGTH) {
    throw new Error(`Keep the view name to ${MAX_VIEW_NAME_LENGTH} characters or fewer.`);
  }
  return trimmed;
};

/**
 * Writers for saved views: each is one queued mutation with its row shown at once. A view lives in
 * the member's own scope or in a team they can write; team views always store exactly their team
 * in `filters.teams`, matching the server's `validateTeamFilters`.
 */
export function useViewActions(): ViewActions {
  const { engine, store } = useSyncEngine();
  const snapshot = useReplicaSnapshot("views", readViewsSnapshot, VIEWS_TABLES);
  const ready = snapshot?.ready === true;

  const requireReady = useCallback(() => {
    if (snapshot === undefined || !snapshot.ready) {
      throw new Error("Your views are still loading. Try again in a moment.");
    }
    return snapshot;
  }, [snapshot]);

  const createView = useCallback(
    async ({ name, filters, display, teamId }: CreateViewInput) => {
      const { workspaceId, userScope, memberId, writableTeamIds } = requireReady();
      const cleaned = cleanName(name);
      const parsedFilters = parseViewFilters(filters);
      if (!parsedFilters.ok) throw new Error("The filters are not valid.");
      const parsedDisplay = viewDisplaySchema.safeParse(display);
      if (!parsedDisplay.success) throw new Error("The display settings are not valid.");
      if (teamId !== undefined && !writableTeamIds.includes(teamId)) {
        throw new Error("You can only share a view with a team you can edit.");
      }
      const scopeKey = teamId === undefined ? userScope : `team:${teamId}`;
      const finalFilters =
        teamId === undefined
          ? parsedFilters.filters
          : { ...parsedFilters.filters, teams: [teamId] };
      const viewId = newLogicalId();
      const now = Date.now();
      await engine.write({
        fn: CREATE_FN,
        args: {
          workspaceId,
          viewId,
          scopeKey,
          name: cleaned,
          filters: finalFilters,
          display: parsedDisplay.data,
        },
        scopeKey,
        optimistic: {
          table: "views",
          id: viewId,
          scopeKey,
          rev: 0,
          data: {
            id: viewId,
            scopeKey,
            rev: 0,
            createdAt: now,
            updatedAt: now,
            createdBy: { kind: "member", id: memberId },
            ...(teamId === undefined ? {} : { teamId }),
            name: cleaned,
            filters: finalFilters,
            display: parsedDisplay.data,
          },
        },
      });
      return viewId;
    },
    [engine, requireReady],
  );

  const existing = useCallback(
    async (viewId: string): Promise<LocalRow> => {
      const row = await store.getRow("views", viewId);
      if (row === null || row.data.archivedAt !== undefined) {
        throw new Error("This view is no longer available.");
      }
      return row;
    },
    [store],
  );

  const writeUpdate = useCallback(
    async (row: LocalRow, patch: UpdateViewInput) => {
      const { workspaceId } = requireReady();
      const args: Record<string, unknown> = { workspaceId, viewId: row.id };
      const data: Record<string, unknown> = { ...row.data, updatedAt: Date.now() };
      if (patch.name !== undefined) {
        const cleaned = cleanName(patch.name);
        args.name = cleaned;
        data.name = cleaned;
      }
      if (patch.filters !== undefined) {
        const parsed = parseViewFilters(patch.filters);
        if (!parsed.ok) throw new Error("The filters are not valid.");
        const rowTeamId = typeof row.data.teamId === "string" ? row.data.teamId : null;
        const filters =
          rowTeamId === null ? parsed.filters : { ...parsed.filters, teams: [rowTeamId] };
        args.filters = filters;
        data.filters = filters;
      }
      if (patch.display !== undefined) {
        const parsed = viewDisplaySchema.safeParse(patch.display);
        if (!parsed.success) throw new Error("The display settings are not valid.");
        args.display = parsed.data;
        data.display = parsed.data;
      }
      if (Object.keys(args).length === 2) return;
      await engine.write({
        fn: UPDATE_FN,
        args,
        scopeKey: row.scopeKey,
        optimistic: { ...row, data },
      });
    },
    [engine, requireReady],
  );

  const updateView = useCallback(
    async (viewId: string, patch: UpdateViewInput) => {
      const row = await existing(viewId);
      // The server refuses an edit of a newer-version view too; refusing here sends nothing.
      if (toSavedView(row)?.state === "newer") throw new Error(NEWER_VERSION_MESSAGE);
      await writeUpdate(row, patch);
    },
    [existing, writeUpdate],
  );

  const renameView = useCallback(
    (viewId: string, name: string) => updateView(viewId, { name }),
    [updateView],
  );

  const moveView = useCallback(
    async (viewId: string, toScopeKey: string) => {
      const { workspaceId, userScope, memberId, writableTeamIds } = requireReady();
      const row = await existing(viewId);
      if (toSavedView(row)?.state === "newer") throw new Error(NEWER_VERSION_MESSAGE);
      const creator = row.data.createdBy as { kind?: unknown; id?: unknown } | null | undefined;
      if (creator?.kind !== "member" || creator.id !== memberId) {
        throw new Error("Only the creator can move a view.");
      }
      if (row.scopeKey === toScopeKey) throw new Error("The view is already in this scope.");
      let destTeamId: string | null = null;
      if (toScopeKey === userScope) {
        destTeamId = null;
      } else if (toScopeKey.startsWith("team:")) {
        destTeamId = toScopeKey.slice("team:".length);
        if (destTeamId === "" || !writableTeamIds.includes(destTeamId)) {
          throw new Error("No write access to this team.");
        }
      } else {
        throw new Error("A view lives in your own scope or in a team you can write.");
      }
      const parsedFilters = parseViewFilters(row.data.filters);
      if (!parsedFilters.ok) {
        throw new Error(
          parsedFilters.reason === "unsupported-version"
            ? NEWER_VERSION_MESSAGE
            : "The view filters are not valid.",
        );
      }
      const now = Date.now();
      let filters = parsedFilters.filters;
      let data: Record<string, unknown> = { ...row.data };
      const needsTeamFilter =
        destTeamId !== null && !(filters.teams?.length === 1 && filters.teams[0] === destTeamId);
      if (needsTeamFilter && destTeamId !== null) {
        filters = { ...filters, teams: [destTeamId] };
        data = { ...data, filters, updatedAt: now };
        await engine.write({
          fn: UPDATE_FN,
          args: { workspaceId, viewId, filters },
          scopeKey: row.scopeKey,
          optimistic: { ...row, data },
        });
      }
      const nextData: Record<string, unknown> = {
        ...data,
        scopeKey: toScopeKey,
        updatedAt: now,
      };
      if (destTeamId !== null) nextData.teamId = destTeamId;
      else delete nextData.teamId;
      await engine.write({
        fn: MOVE_FN,
        args: { workspaceId, viewId, toScopeKey },
        scopeKey: toScopeKey,
        optimistic: { ...row, scopeKey: toScopeKey, data: nextData },
      });
    },
    [engine, existing, requireReady],
  );

  const archiveView = useCallback(
    async (viewId: string) => {
      const { workspaceId } = requireReady();
      const row = await existing(viewId);
      const now = Date.now();
      await engine.write({
        fn: ARCHIVE_FN,
        args: { workspaceId, viewId },
        scopeKey: row.scopeKey,
        optimistic: { ...row, data: { ...row.data, archivedAt: now, updatedAt: now } },
      });
    },
    [engine, existing, requireReady],
  );

  return { ready, createView, renameView, updateView, moveView, archiveView };
}

export type ViewEvalState = {
  /** The member id, the zone and the week start are known: a filter that uses them can be read. */
  ready: boolean;
  ctx: EvalContext & { statusCategoryById: ReadonlyMap<string, StatusCategory> };
};

const NO_STATUSES: readonly { id: string; category: StatusCategory }[] = [];

/**
 * What `evaluateView` needs on a team screen: who "me" is, today in the viewer's zone (a minute
 * clock), the week start, the team's status categories and the lease map (empty until the agents
 * server ships `issueLeases`). `ready` is false until the `user:` scope is downloaded; a screen
 * whose filter does not use `me` or a date can ignore it.
 */
export function useViewEvalContext(
  teamId: string,
  statuses: readonly { id: string; category: StatusCategory }[] = NO_STATUSES,
): ViewEvalState {
  const prefs = useMemberPrefs();
  const leaseRows = useReplicaRows("issueLeases", { scopeKey: `team:${teamId}` });
  const expiries = useMemo(
    () =>
      (leaseRows ?? []).flatMap((row) => {
        const holder = row.data.holder as { expiresAt?: unknown } | null | undefined;
        return typeof holder?.expiresAt === "number" ? [holder.expiresAt] : [];
      }),
    [leaseRows],
  );
  const clock = useClock(prefs.effectiveZone, expiries);
  const weekStartsOn: IsoWeekday = prefs.weekStartsOn ?? 1;

  const ctx = useMemo<ViewEvalState["ctx"]>(
    () => ({
      memberId: prefs.memberId,
      today: clock.today,
      weekStartsOn,
      statusCategoryById: new Map(statuses.map((status) => [status.id, status.category])),
      leasesByIssue: leasesFromRows(
        (leaseRows ?? []).map((row) => ({ issueId: row.data.issueId, holder: row.data.holder })),
        clock.nowMs,
      ),
      nowMs: clock.nowMs,
    }),
    [prefs.memberId, clock, weekStartsOn, statuses, leaseRows],
  );
  return useMemo(() => ({ ready: prefs.ready, ctx }), [prefs.ready, ctx]);
}
