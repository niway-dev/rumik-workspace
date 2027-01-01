import { useMemo, useState } from "react";
import type { BoardItem, LabelRow, MemberRow, StatusRow } from "./draft-overlay";
import { useReplicaSnapshot } from "./hooks";
import { pinIdOf } from "./home-pins";
import { useMemberPrefs } from "./member-prefs";
import { ROSTER_TABLES, readRoster } from "./roster";
import {
  useViewActions,
  useViewEvalContext,
  useViews,
  type SavedView,
  type ViewEvalState,
} from "./views";
import {
  DEFAULT_SELECTION,
  PRESET_LABELS,
  TEAM_PRESET_IDS,
  TEAM_SCREEN_PRESET_IDS,
  applyFilterGroup,
  evaluateView,
  filterGroupsOf,
  filtersEqual,
  groupViewItems,
  STATUS_GROUP_PREFIX,
  withEmptyStatusGroups,
  isTeamOnlyFilter,
  presetOf,
  resolveSelection,
  type DefaultViewRef,
  type FilterBarField,
  type FilterGroupSpec,
  type PinRef,
  type PresetId,
  type ViewDisplay,
  type ViewGroupBy,
  type ViewOrderBy,
  type ViewFiltersV1,
  type ViewGroup,
  type ViewSelection,
} from "@rumik/domain/views";

/**
 * What the view tabs and view actions draw. These shapes are the props of `ViewTabs` and
 * `ViewActions` in `@rumik/web-ui`, which this package must not import; the apps spread them into
 * the components, and the type-check of each app proves the two stay equal.
 */
export type ViewVisibility = "personal" | "team";

export type TeamViewSwitcher = {
  presets: readonly { id: string; label: string }[];
  views: readonly {
    id: string;
    label: string;
    newer: boolean;
    /** Personal (private) or shared with the current team. */
    scope: "personal" | "team";
    /** The server would refuse an edit or archive by this member. */
    readOnly?: boolean;
    /** The member created the view and can move it between personal and team scope. */
    canMove?: boolean;
  }[];
  selectedId: string;
  ready: boolean;
  canSave: boolean;
  /** The active selection is pinned to Home's Pins. */
  pinned: boolean;
  /** The member can write the current team: saving may share the view with it. */
  canShare: boolean;
  /** The selected saved view can be updated in place with the current draft. */
  canSaveChanges: boolean;
  onSelect(id: string): void;
  /** The `+` after the tabs: forks the current filters into a new private view, then opens it. */
  onAdd(): Promise<void>;
  onSave(name: string, visibility?: ViewVisibility): Promise<void>;
  onSaveChanges(): Promise<void>;
  onRename(id: string, name: string): Promise<void>;
  onArchive(id: string): Promise<void>;
  onTogglePin(): Promise<void>;
  onShareWithTeam(id: string): Promise<void>;
  onMakePersonal(id: string): Promise<void>;
};

export type TeamFilterMenu = {
  groups: readonly FilterGroupSpec[];
  onChange(field: string, selected: string[]): void;
  onClear(): void;
};

export type TeamDisplayMenu = {
  groupBy: ViewGroupBy;
  orderBy: ViewOrderBy;
  onChange(patch: { groupBy?: ViewGroupBy; orderBy?: ViewOrderBy }): void;
  /** The current selection is this team's default view. */
  isDefault: boolean;
  onSetDefault(): Promise<void>;
  onClearDefault(): Promise<void>;
  canSaveChanges: boolean;
  onSaveChanges(): Promise<void>;
  canSaveAsNew: boolean;
  canShare: boolean;
  onSaveAsNew(name: string, visibility?: ViewVisibility): Promise<void>;
};

/** Built-in presets whose tab shows a live count of the rows it matches. */
export const COUNTED_PRESETS = ["needs-attention", "agent-leases", "my-active-work"] as const;

/** Tab labels a team screen shows where the preset's own label reads differently. */
export const TAB_LABEL_OVERRIDES: Partial<Record<string, string>> = {
  "agent-leases": "Ready for agents",
};

/**
 * A view's groups as the shared list draws them. A status group also carries its status id, so
 * its section gets a `+` that opens a new issue in that status; other groups get none. Like the
 * board, a list grouped by status also shows the team's statuses that hold no row.
 */
export function listGroupsOf<T>(groups: readonly ViewGroup<T>[], statuses: readonly StatusRow[]) {
  return withEmptyStatusGroups(groups, statuses).map((group) => ({
    ...group,
    ...(group.key.startsWith(STATUS_GROUP_PREFIX)
      ? { statusId: group.key.slice(STATUS_GROUP_PREFIX.length) }
      : {}),
  }));
}

export const AGENT_LEASES_EMPTY = "No issue is held by an agent right now.";

/** The name of a view made with `+`, and why a view action was refused. Default English. */
export const TEAM_VIEW_WORDS = {
  untitled: "Untitled view",
  shareForbidden: "You can only share a view with a team you can edit.",
  cannotSave: "This view cannot be saved.",
  accountLoading: "Your account is still loading. Try again in a moment.",
};

export type TeamViewsInput = {
  team: { teamId: string };
  statuses: StatusRow[];
  labels: LabelRow[];
  members: MemberRow[];
  projects: { id: string; name: string }[];
  /** The view the screen was opened on: a preset id or a saved view's row id (a URL or a tab). */
  view: string | undefined;
  /**
   * `layout` is `"calendar"` when the chosen saved view was stored as a calendar: the screen then
   * opens that layout. It is absent for every other view, which keeps the layout the member has.
   */
  onSelect(view: string, layout?: "calendar"): void;
  /** The layout the screen shows now: a view saved from the calendar is stored as one. */
  layout?: "board" | "list" | "calendar";
  /** Those words in the screen's language. */
  words?: typeof TEAM_VIEW_WORDS;
};

/** What the team screen needs from the views layer: the selection, its filters and the toolbar menus. */
export type TeamViewsState = {
  selection: ViewSelection;
  /** The selection's filters with the member's unsaved edits from the filter menu. */
  filters: ViewFiltersV1;
  /** The selection's display with the member's unsaved edits from the display menu. */
  display: ViewDisplay;
  /** A saved view made by a newer version: no rows, no edits. */
  newer: boolean;
  /** Filters or display differ from the stored selection: show Reset and Save. */
  dirty: boolean;
  /** Who the selection is for: the team, or only the member. */
  scope: "team" | "private";
  evalState: ViewEvalState;
  switcher: TeamViewSwitcher;
  filterMenu: TeamFilterMenu;
  displayMenu: TeamDisplayMenu;
  reset(): void;
};

const BAR_KEEPS = new Set(["v", "teams"]);

const displayEqual = (a: ViewDisplay, b: ViewDisplay) =>
  a.layout === b.layout && a.groupBy === b.groupBy && a.orderBy === b.orderBy;

/**
 * The display a new view stores: the calendar when the screen shows it, and otherwise a list or a
 * board (a board only when the view groups by status, as the schema requires) in place of one.
 */
export function displayToSave(display: ViewDisplay, layout: TeamViewsInput["layout"]): ViewDisplay {
  if (layout === "calendar") return { ...display, layout: "calendar" };
  if (display.layout !== "calendar") return display;
  return {
    ...display,
    layout: layout === "board" && display.groupBy === "status" ? "board" : "list",
  };
}

const isTeamPreset = (id: PresetId): boolean => (TEAM_PRESET_IDS as readonly string[]).includes(id);

/** The ref `memberPrefs.pins` stores for a team screen's selection. */
export function selectionPinRef(selection: ViewSelection, teamId: string): PinRef {
  if (selection.kind === "view") return { kind: "view", id: selection.id };
  if (isTeamPreset(selection.id)) return { kind: "preset", id: selection.id, teamId };
  return { kind: "preset", id: selection.id };
}

/** The ref `memberPrefs.defaultViewsByTeam[teamId]` stores for a team screen's selection. */
export function selectionDefaultRef(selection: ViewSelection, teamId: string): DefaultViewRef {
  const ref = selectionPinRef(selection, teamId);
  if (ref.kind === "team") return { kind: "preset", id: "all-issues", teamId };
  return ref;
}

/** The filters, the display and the "made by a newer version" flag of whatever is selected. */
function selectionContent(
  selection: ViewSelection,
  teamId: string,
  views: ReturnType<typeof useViews>["views"],
): { filters: ViewFiltersV1; display: ViewDisplay; newer: boolean } {
  if (selection.kind === "view") {
    const saved = views.find((view) => view.id === selection.id);
    if (saved !== undefined && saved.filters !== null && saved.display !== null) {
      return { filters: saved.filters, display: saved.display, newer: false };
    }
    const fallback = presetOf("all-issues", teamId)!;
    return { filters: fallback.filters, display: fallback.display, newer: true };
  }
  const preset = presetOf(selection.id, teamId) ?? presetOf("all-issues", teamId)!;
  return { filters: preset.filters, display: preset.display, newer: false };
}

/** The saved-views layer of a team screen on the replica: switcher, filter menu, display and the selection. */
export function useTeamViews(input: TeamViewsInput): TeamViewsState {
  const { team, statuses, labels, members, projects, view, onSelect, layout } = input;
  const words = input.words ?? TEAM_VIEW_WORDS;
  const { views, ready: viewsReady, canWriteTeam, memberId: viewsMemberId } = useViews(team.teamId);
  const actions = useViewActions();
  const evalState = useViewEvalContext(team.teamId, statuses);
  const prefs = useMemberPrefs();
  const roster = useReplicaSnapshot("team-views-roster", readRoster, ROSTER_TABLES);
  const memberId = viewsMemberId ?? prefs.memberId;
  const viewerRole = roster?.members.find((member) => member.id === memberId)?.role;
  const isAdmin = viewerRole === "owner" || viewerRole === "admin";
  const isLead =
    memberId !== null &&
    (roster?.entries.some(
      (entry) =>
        entry.teamId === team.teamId && entry.memberId === memberId && entry.role === "lead",
    ) ??
      false);

  const defaultRef = prefs.defaultViewsByTeam[team.teamId];
  const defaultCandidate =
    defaultRef !== undefined &&
    (defaultRef.kind === "view" ||
      defaultRef.teamId === undefined ||
      defaultRef.teamId === team.teamId)
      ? defaultRef.id
      : undefined;
  const selection = resolveSelection([view], new Set(views.map((row) => row.id)), defaultCandidate);
  const selectionKind = selection.kind;
  const selectionId = selection.id;
  // `selection` is a fresh object each render; its content only depends on kind, id, the views
  // rows and the team, so the filters and display keep their identity across unrelated renders.
  const base = useMemo(
    () => selectionContent(selection, team.teamId, views),
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [selectionKind, selectionId, team.teamId, views],
  );
  // The edits belong to the selection they were made on: another selection starts from its own content.
  const [edits, setEdits] = useState<{
    selectionId: string;
    filters: ViewFiltersV1;
    display: ViewDisplay;
  } | null>(null);
  const current = edits !== null && edits.selectionId === selection.id ? edits : null;
  const filters = current?.filters ?? base.filters;
  const display = current?.display ?? base.display;
  const editTo = (next: { filters?: ViewFiltersV1; display?: ViewDisplay }) =>
    setEdits({
      selectionId: selection.id,
      filters: next.filters ?? filters,
      display: next.display ?? display,
    });
  // Moving to any view, or back to this one later, starts from the stored content, never from old edits.
  const select = (id: string) => {
    setEdits(null);
    const stored = views.find((row) => row.id === id)?.display?.layout;
    if (stored === "calendar") onSelect(id, "calendar");
    else onSelect(id);
  };

  const selectedView =
    selection.kind === "view" ? views.find((row) => row.id === selection.id) : undefined;
  const canEditView = (row: SavedView): boolean => {
    if (row.teamId === null) {
      return memberId !== null && row.scopeKey === `user:${memberId}`;
    }
    if (!canWriteTeam) return false;
    const isCreator = row.createdByMemberId !== null && row.createdByMemberId === memberId;
    return isCreator || isLead || isAdmin;
  };
  const canMoveView = (row: SavedView): boolean => {
    if (row.state === "newer" || !canWriteTeam) return false;
    if (row.createdByMemberId === null || row.createdByMemberId !== memberId) return false;
    return row.teamId !== null || (memberId !== null && row.scopeKey === `user:${memberId}`);
  };

  const differs =
    !base.newer && (!filtersEqual(filters, base.filters) || !displayEqual(display, base.display));
  const canSaveDraft = differs;
  const canSave = canSaveDraft;
  const canSaveChanges =
    canSaveDraft &&
    selectedView !== undefined &&
    selectedView.state !== "newer" &&
    canEditView(selectedView);
  const scope: "team" | "private" =
    selection.kind === "preset"
      ? selection.id === "my-active-work"
        ? "private"
        : "team"
      : views.find((row) => row.id === selection.id)?.teamId == null
        ? "private"
        : "team";

  const activePinRef = selectionPinRef(selection, team.teamId);
  const activeDefaultRef = selectionDefaultRef(selection, team.teamId);
  const pinned = prefs.pins.some((pin) => pinIdOf(pin) === pinIdOf(activePinRef));
  const isDefault = defaultRef !== undefined && pinIdOf(defaultRef) === pinIdOf(activeDefaultRef);

  const saveNew = async (name: string, visibility: ViewVisibility = "personal") => {
    if (visibility === "team" && !canWriteTeam) {
      throw new Error(words.shareForbidden);
    }
    const id = await actions.createView({
      name,
      filters,
      display: displayToSave(display, layout),
      ...(visibility === "team" ? { teamId: team.teamId } : {}),
    });
    select(id);
  };
  const saveChanges = async () => {
    if (!canSaveChanges || selectedView === undefined) {
      throw new Error(words.cannotSave);
    }
    await actions.updateView(selectedView.id, {
      filters,
      display: displayToSave(display, layout),
    });
  };

  const switcher: TeamViewSwitcher = {
    presets: TEAM_SCREEN_PRESET_IDS.map((id) => ({
      id,
      label: TAB_LABEL_OVERRIDES[id] ?? PRESET_LABELS[id],
    })),
    views: views.map((row) => ({
      id: row.id,
      label: row.name,
      newer: row.state === "newer",
      scope: row.teamId === null ? "personal" : "team",
      readOnly: !canEditView(row),
      canMove: canMoveView(row),
    })),
    selectedId: selection.id,
    ready: actions.ready && viewsReady,
    canSave,
    pinned,
    canShare: canWriteTeam,
    canSaveChanges,
    onSelect: select,
    onAdd: async () => {
      const id = await actions.createView({
        name: words.untitled,
        filters,
        display: displayToSave(display, layout),
      });
      select(id);
    },
    onSave: saveNew,
    onSaveChanges: saveChanges,
    onRename: (id, name) => actions.renameView(id, name),
    onArchive: async (id) => {
      await actions.archiveView(id);
      if (id === selection.id) select(DEFAULT_SELECTION.id);
    },
    onTogglePin: () => prefs.togglePin(activePinRef),
    onShareWithTeam: (id) => actions.moveView(id, `team:${team.teamId}`),
    onMakePersonal: async (id) => {
      if (memberId === null) {
        throw new Error(words.accountLoading);
      }
      await actions.moveView(id, `user:${memberId}`);
    },
  };

  const filterMenu: TeamFilterMenu = {
    groups: filterGroupsOf(filters, {
      statuses,
      members: members.map((member) => ({ id: member.memberId, name: member.displayName })),
      labels,
      projects,
    }),
    onChange: (field, selected) =>
      editTo({ filters: applyFilterGroup(filters, field as FilterBarField, selected) }),
    onClear: () =>
      editTo({
        filters: Object.fromEntries(
          Object.entries(filters).filter(([key]) => BAR_KEEPS.has(key)),
        ) as ViewFiltersV1,
      }),
  };

  const displayMenu: TeamDisplayMenu = {
    groupBy: display.groupBy,
    orderBy: display.orderBy,
    onChange: (patch) => {
      const next: ViewDisplay = { ...display, ...patch };
      // The board needs groups by status; any other grouping is a list, as the schema requires.
      if (next.groupBy !== "status" && next.layout === "board") next.layout = "list";
      editTo({ display: next });
    },
    isDefault,
    onSetDefault: () => prefs.setTeamDefaultView(team.teamId, activeDefaultRef),
    onClearDefault: () => prefs.setTeamDefaultView(team.teamId, null),
    canSaveChanges,
    onSaveChanges: saveChanges,
    canSaveAsNew: canSave,
    canShare: canWriteTeam,
    onSaveAsNew: saveNew,
  };

  return {
    selection,
    filters,
    display,
    newer: base.newer,
    dirty: differs,
    scope,
    evalState,
    switcher,
    filterMenu,
    displayMenu,
    reset: () => setEdits(null),
  };
}

/**
 * The live count of each counted preset's tab, from the rows the screen already has. `null` while
 * the member's scope is still syncing (the count would be wrong, not just late).
 */
export function viewCountsOf(
  items: readonly BoardItem[],
  evalState: ViewEvalState,
  teamId: string,
  names: Parameters<typeof viewRows>[3],
): Record<string, number | null> {
  return Object.fromEntries(
    COUNTED_PRESETS.map((id) => {
      const preset = presetOf(id, teamId)!;
      const rows = viewRows(
        items,
        { filters: preset.filters, display: preset.display, newer: false, evalState },
        teamId,
        names,
      );
      return [id, rows.status === "ready" ? rows.count : null];
    }),
  );
}

export type ViewRows =
  | { status: "syncing" }
  | { status: "ready"; groups: ViewGroup<BoardItem>[]; count: number };

/**
 * The rows a view shows, grouped and ordered. A private draft create carries only what its op
 * names, so it stays in the list only while the filters name at most the team. A filter on "me"
 * waits for the member's scope: before it, the rows would be wrong, not just late.
 */
export function viewRows(
  items: readonly BoardItem[],
  views: Pick<TeamViewsState, "filters" | "display" | "newer" | "evalState">,
  teamId: string,
  names: {
    statuses: StatusRow[];
    members: MemberRow[];
    projects: { id: string; name: string }[];
  },
): ViewRows {
  // `me` and the date tokens read the member's scope (id, zone, week start); before it they would be wrong.
  const needsMember =
    views.filters.assignee?.includes("me") === true || views.filters.due !== undefined;
  if (needsMember && !views.evalState.ready) return { status: "syncing" };
  const matched = views.newer
    ? []
    : [
        ...items.filter((item) => item.draft && isTeamOnlyFilter(views.filters)),
        ...evaluateView(
          views.filters,
          items
            .filter((item) => !item.draft)
            .map((item) => ({
              item,
              id: item.id,
              teamId,
              statusId: item.statusId,
              priority: item.priority,
              labelIds: item.labelIds,
              assigneeMemberId: item.assigneeMemberId,
              projectId: item.projectId,
              dueDate: item.dueDate,
            })),
          views.evalState.ctx,
        ).map((row) => row.item),
      ];
  const groups = groupViewItems(matched, views.display, {
    statuses: names.statuses,
    members: new Map(names.members.map((member) => [member.memberId, member.displayName])),
    projects: new Map(names.projects.map((project) => [project.id, project.name])),
  });
  return { status: "ready", groups, count: matched.length };
}
