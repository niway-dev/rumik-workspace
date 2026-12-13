import { useState } from "react";
import type { BoardItem, LabelRow, MemberRow, StatusRow } from "./draft-overlay";
import { useViewActions, useViewEvalContext, useViews, type ViewEvalState } from "./views";
import {
  DEFAULT_SELECTION,
  PRESET_LABELS,
  TEAM_SCREEN_PRESET_IDS,
  applyFilterGroup,
  evaluateView,
  filterGroupsOf,
  filtersEqual,
  groupViewItems,
  isTeamOnlyFilter,
  presetOf,
  resolveSelection,
  type FilterBarField,
  type FilterGroupSpec,
  type ViewDisplay,
  type ViewFiltersV1,
  type ViewGroup,
  type ViewSelection,
} from "@rumik/domain/views";

/**
 * What the view switcher draws. These two shapes are the props of `ViewSwitcher` and `FilterBar`
 * in `@rumik/web-ui`, which this package must not import; the apps spread them into the
 * components, and the type-check of each app proves the two stay equal.
 */
export type TeamViewSwitcher = {
  presets: readonly { id: string; label: string }[];
  views: readonly { id: string; label: string; newer: boolean; readOnly?: boolean }[];
  selectedId: string;
  ready: boolean;
  canSave: boolean;
  onSelect(id: string): void;
  onSave(name: string): Promise<void>;
  onRename(id: string, name: string): Promise<void>;
  onArchive(id: string): Promise<void>;
};

export type TeamFilterBar = {
  groups: readonly FilterGroupSpec[];
  onChange(field: string, selected: string[]): void;
  onClear(): void;
};

export const AGENT_LEASES_EMPTY = "No issue is held by an agent right now.";

export type TeamViewsInput = {
  team: { teamId: string };
  statuses: StatusRow[];
  labels: LabelRow[];
  members: MemberRow[];
  projects: { id: string; name: string }[];
  /** The view the screen was opened on: a preset id or a saved view's row id (a URL or a tab). */
  view: string | undefined;
  onSelect(view: string): void;
};

/** What the team screen needs from the views layer: the selection, its filters and the two bars. */
export type TeamViewsState = {
  selection: ViewSelection;
  /** The selection's filters with the member's unsaved edits from the filter bar. */
  filters: ViewFiltersV1;
  display: ViewDisplay;
  /** A saved view made by a newer version: no rows, no edits. */
  newer: boolean;
  evalState: ViewEvalState;
  switcher: TeamViewSwitcher;
  filterBar: TeamFilterBar;
};

const BAR_KEEPS = new Set(["v", "teams"]);

const isEmptyDraft = (filters: ViewFiltersV1) => isTeamOnlyFilter(filters);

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

/** The saved-views layer of a team screen on the replica: switcher, filter bar and the selection. */
export function useTeamViews(input: TeamViewsInput): TeamViewsState {
  const { team, statuses, labels, members, projects, view, onSelect } = input;
  const { views, ready: viewsReady } = useViews(team.teamId);
  const actions = useViewActions();
  const evalState = useViewEvalContext(team.teamId, statuses);

  const selection = resolveSelection([view], new Set(views.map((row) => row.id)));
  const base = selectionContent(selection, team.teamId, views);
  // The edits belong to the selection they were made on: another selection starts from its own filters.
  const [edits, setEdits] = useState<{ selectionId: string; filters: ViewFiltersV1 } | null>(null);
  const filters =
    edits !== null && edits.selectionId === selection.id ? edits.filters : base.filters;
  const edit = (next: ViewFiltersV1) => setEdits({ selectionId: selection.id, filters: next });
  // Moving to any view, or back to this one later, starts from the stored filters, never from old edits.
  const select = (id: string) => {
    setEdits(null);
    onSelect(id);
  };

  const differs = !base.newer && !filtersEqual(filters, base.filters);
  const canSave = differs && (selection.kind === "preset" || !isEmptyDraft(filters));

  const switcher: TeamViewSwitcher = {
    presets: TEAM_SCREEN_PRESET_IDS.map((id) => ({ id, label: PRESET_LABELS[id] })),
    views: views.map((row) => ({
      id: row.id,
      label: row.name,
      newer: row.state === "newer",
      // A team's shared view is edited by its creator, a lead or an admin; this layer manages private ones.
      readOnly: row.teamId !== null,
    })),
    selectedId: selection.id,
    ready: actions.ready && viewsReady,
    canSave,
    onSelect: select,
    onSave: async (name) => {
      const id = await actions.createView({ name, filters, display: base.display });
      select(id);
    },
    onRename: (id, name) => actions.renameView(id, name),
    onArchive: async (id) => {
      await actions.archiveView(id);
      if (id === selection.id) select(DEFAULT_SELECTION.id);
    },
  };

  const filterBar: TeamFilterBar = {
    groups: filterGroupsOf(filters, {
      statuses,
      members: members.map((member) => ({ id: member.memberId, name: member.displayName })),
      labels,
      projects,
    }),
    onChange: (field, selected) =>
      edit(applyFilterGroup(filters, field as FilterBarField, selected)),
    onClear: () =>
      edit(
        Object.fromEntries(
          Object.entries(filters).filter(([key]) => BAR_KEEPS.has(key)),
        ) as ViewFiltersV1,
      ),
  };

  return {
    selection,
    filters,
    display: base.display,
    newer: base.newer,
    evalState,
    switcher,
    filterBar,
  };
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
