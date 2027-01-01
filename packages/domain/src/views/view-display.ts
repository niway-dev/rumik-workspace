// What a view screen needs beyond the evaluator: grouping and ordering the rows a view matched,
// the built-in presets by id, the `?view=` parameter, and small helpers over a filter. Pure, so the
// web and the desktop show the same groups.
import type { StatusCategory, ViewDisplay, ViewFiltersV1 } from "./filters";
import {
  activePreset,
  agentLeasesPreset,
  allIssuesPreset,
  myActiveWorkPreset,
  needsAttentionPreset,
} from "./presets";
import type { ViewPreset } from "./presets";
import { PRESET_IDS, TEAM_PRESET_IDS } from "./refs";
import type { PresetId } from "./refs";

/** The presets a team screen offers, in the order of the switcher: the team's four, then My active work. */
export const TEAM_SCREEN_PRESET_IDS = [...TEAM_PRESET_IDS, "my-active-work"] as const;
export type TeamScreenPresetId = (typeof TEAM_SCREEN_PRESET_IDS)[number];

export const PRESET_LABELS: Record<PresetId, string> = {
  "all-issues": "All issues",
  active: "Active",
  "needs-attention": "Needs attention",
  "agent-leases": "Agent leases",
  "my-active-work": "My active work",
  today: "Today",
  "this-week": "This week",
};

/** A preset's filters and display, or `null` for a team preset with no team and for the day views. */
export function presetOf(id: PresetId, teamId?: string): ViewPreset | null {
  switch (id) {
    case "all-issues":
      return teamId === undefined ? null : allIssuesPreset(teamId);
    case "active":
      return teamId === undefined ? null : activePreset(teamId);
    case "needs-attention":
      return teamId === undefined ? null : needsAttentionPreset(teamId);
    case "agent-leases":
      return teamId === undefined ? null : agentLeasesPreset(teamId);
    case "my-active-work":
      return myActiveWorkPreset();
    case "today":
    case "this-week":
      return null;
  }
}

// ---- which view a team screen opens ---------------------------------------------------------

/** What a team screen shows: a built-in preset, or a saved view by its row id. */
export type ViewSelection = { kind: "preset"; id: PresetId } | { kind: "view"; id: string };

export const DEFAULT_SELECTION: ViewSelection = { kind: "preset", id: "all-issues" };

const isPresetId = (value: string): value is PresetId =>
  (PRESET_IDS as readonly string[]).includes(value);
const isTeamScreenPreset = (value: string): value is TeamScreenPresetId =>
  (TEAM_SCREEN_PRESET_IDS as readonly string[]).includes(value);

/** The `?view=` value of a selection: the preset id, or the view row's id. */
export function viewParamOf(selection: ViewSelection): string {
  return selection.id;
}

/** Reads a `?view=` value. A preset id names the preset; anything else non-empty names a view row. */
export function parseViewParam(param: string | null | undefined): ViewSelection | null {
  if (param === null || param === undefined || param === "") return null;
  return isPresetId(param) ? { kind: "preset", id: param } : { kind: "view", id: param };
}

/**
 * The view a team screen opens (AC13): the first candidate that can open, then the team's default
 * view (`fallback`), else All issues. The candidates come in order, the URL's `view` then the
 * desktop tab's stored view. A saved view can open only when it exists (`knownViewIds`: present
 * and not archived); Today and This week are their own screens, so a team screen skips them.
 */
export function resolveSelection(
  candidates: readonly (string | null | undefined)[],
  knownViewIds: ReadonlySet<string>,
  fallback: string | null | undefined = null,
): ViewSelection {
  for (const candidate of [...candidates, fallback]) {
    const selection = parseViewParam(candidate);
    if (selection === null) continue;
    if (
      selection.kind === "preset"
        ? isTeamScreenPreset(selection.id)
        : knownViewIds.has(selection.id)
    ) {
      return selection;
    }
  }
  return DEFAULT_SELECTION;
}

// ---- filters --------------------------------------------------------------------------------

export type FilterField = Exclude<keyof ViewFiltersV1, "v">;

/** The same filters, whatever the key order. */
export function filtersEqual(a: ViewFiltersV1, b: ViewFiltersV1): boolean {
  // Order inside a list does not matter (its entries are ORed), so unchecking and re-checking an
  // option does not make the filters differ.
  const canonical = (filters: ViewFiltersV1) =>
    JSON.stringify(
      Object.entries(filters)
        .map(([key, value]): [string, unknown] => [
          key,
          Array.isArray(value) ? [...value].sort() : value,
        ])
        .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
    );
  return canonical(a) === canonical(b);
}

/**
 * `filters` with one field set. An empty list removes the field instead: a present empty array
 * matches nothing (see `viewFiltersV1Schema`), and clearing a chip means "no filter".
 */
export function setFilterValues(
  filters: ViewFiltersV1,
  field: FilterField,
  values: readonly (string | number)[],
): ViewFiltersV1 {
  const next: Record<string, unknown> = { ...filters };
  if (values.length === 0) delete next[field];
  else next[field] = [...values];
  return next as ViewFiltersV1;
}

/** True when the filter names at most a team, so a private draft create still belongs in the list. */
export function isTeamOnlyFilter(filters: ViewFiltersV1): boolean {
  return Object.keys(filters).every((key) => key === "v" || key === "teams");
}

/** A view shows on a team's switcher when it names that team or no team at all. */
export function viewAppliesToTeam(filters: ViewFiltersV1, teamId: string): boolean {
  return filters.teams === undefined || filters.teams.includes(teamId);
}

// ---- grouping and ordering ------------------------------------------------------------------

export type ViewGroupItem = {
  id: string;
  statusId: string;
  priority: number;
  assigneeMemberId?: string | null;
  projectId?: string | null;
  /** Civil date `YYYY-MM-DD`. */
  dueDate?: string | null;
  sortKey: string;
  createdAt?: number;
  updatedAt?: number;
};

export type GroupNames = {
  statuses: readonly { id: string; name: string; category: StatusCategory; position: number }[];
  members: ReadonlyMap<string, string>;
  projects: ReadonlyMap<string, string>;
};

export type ViewGroup<T> = {
  key: string;
  label: string;
  /** Set for a status group, so the screen can draw the glyph. */
  category?: StatusCategory;
  /** The row the group names is gone, so `label` is the app's own word for it, not a name. */
  missing?: true;
  items: T[];
};

// Started first: the work in flight is what a list is opened for.
const CATEGORY_ORDER: StatusCategory[] = [
  "started",
  "review",
  "unstarted",
  "backlog",
  "completed",
  "canceled",
];
const PRIORITY_LABELS = ["No priority", "Urgent", "High", "Medium", "Low"];

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
// Two rows with no sort key (private draft creates) tie and keep the order they came in, which is
// the order the member drafted them; their random ids must not reorder them.
const bySortKey = (a: ViewGroupItem, b: ViewGroupItem) =>
  compare(a.sortKey, b.sortKey) || (a.sortKey === "" ? 0 : compare(a.id, b.id));
/** Urgent (1) to Low (4), then no priority (0). */
const priorityRank = (priority: number) => (priority >= 1 && priority <= 4 ? priority : 5);

function orderItems<T extends ViewGroupItem>(items: T[], orderBy: ViewDisplay["orderBy"]): T[] {
  const sorted = [...items];
  switch (orderBy) {
    case "manual":
      return sorted.sort(bySortKey);
    case "priority":
      return sorted.sort(
        (a, b) => priorityRank(a.priority) - priorityRank(b.priority) || bySortKey(a, b),
      );
    case "dueDate":
      return sorted.sort((a, b) => {
        const left = a.dueDate ?? null;
        const right = b.dueDate ?? null;
        if (left === right) return bySortKey(a, b);
        if (left === null) return 1;
        if (right === null) return -1;
        return compare(left, right) || bySortKey(a, b);
      });
    case "updatedAt":
      return sorted.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || bySortKey(a, b));
    case "createdAt":
      return sorted.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || bySortKey(a, b));
  }
}

/** The key prefix of a status group: `status:<statusId>`. */
export const STATUS_GROUP_PREFIX = "status:";

/** Category first, then the status's own position within it. */
const statusRank = (status: GroupNames["statuses"][number]): number =>
  CATEGORY_ORDER.indexOf(status.category) * 1_000_000 + status.position;

type Bucket = {
  key: string;
  label: string;
  rank: number;
  category?: StatusCategory;
  missing?: true;
};

function bucketOf(item: ViewGroupItem, groupBy: ViewDisplay["groupBy"], names: GroupNames): Bucket {
  switch (groupBy) {
    case "none":
      return { key: "all", label: "All issues", rank: 0 };
    case "status": {
      const status = names.statuses.find((row) => row.id === item.statusId);
      if (status === undefined) {
        return {
          key: `${STATUS_GROUP_PREFIX}${item.statusId}`,
          label: "Unknown",
          rank: Number.MAX_SAFE_INTEGER,
          missing: true,
        };
      }
      return {
        key: `${STATUS_GROUP_PREFIX}${status.id}`,
        label: status.name,
        category: status.category,
        rank: statusRank(status),
      };
    }
    case "priority": {
      const priority = item.priority >= 1 && item.priority <= 4 ? item.priority : 0;
      return {
        key: `priority:${priority}`,
        label: PRIORITY_LABELS[priority]!,
        rank: priorityRank(priority),
      };
    }
    case "assignee": {
      const id = item.assigneeMemberId ?? null;
      if (id === null) return { key: "assignee:none", label: "Unassigned", rank: 2 };
      const name = names.members.get(id);
      return name === undefined
        ? { key: `assignee:${id}`, label: "Former member", rank: 1, missing: true }
        : { key: `assignee:${id}`, label: name, rank: 0 };
    }
    case "project": {
      const id = item.projectId ?? null;
      if (id === null) return { key: "project:none", label: "No project", rank: 2 };
      const name = names.projects.get(id);
      return name === undefined
        ? { key: `project:${id}`, label: "Unknown project", rank: 1, missing: true }
        : { key: `project:${id}`, label: name, rank: 0 };
    }
  }
}

/**
 * The rows of a view, grouped and ordered by its display settings. A group with no rows is not
 * returned, and the input is not mutated. Status groups follow the category order, then the
 * status position; the other groupings sort by label, with the "none" bucket last.
 */
export function groupViewItems<T extends ViewGroupItem>(
  items: readonly T[],
  display: Pick<ViewDisplay, "groupBy" | "orderBy">,
  names: GroupNames,
): ViewGroup<T>[] {
  const buckets = new Map<string, { bucket: Bucket; items: T[] }>();
  for (const item of items) {
    const bucket = bucketOf(item, display.groupBy, names);
    const existing = buckets.get(bucket.key);
    if (existing === undefined) buckets.set(bucket.key, { bucket, items: [item] });
    else existing.items.push(item);
  }
  return [...buckets.values()]
    .sort(
      (a, b) =>
        a.bucket.rank - b.bucket.rank ||
        (display.groupBy === "assignee" || display.groupBy === "project"
          ? compare(a.bucket.label, b.bucket.label)
          : 0),
    )
    .map(({ bucket, items: rows }) => ({
      key: bucket.key,
      label: bucket.label,
      ...(bucket.category === undefined ? {} : { category: bucket.category }),
      ...(bucket.missing ? { missing: bucket.missing } : {}),
      items: orderItems(rows, display.orderBy),
    }));
}

/**
 * Status groups with the statuses that hold no row added as empty groups, in the order
 * `groupViewItems` gives them. Groups of any other kind, and a view with no rows at all, come back
 * as they are.
 */
export function withEmptyStatusGroups<Item>(
  groups: readonly ViewGroup<Item>[],
  statuses: GroupNames["statuses"],
): readonly ViewGroup<Item>[] {
  if (!groups.some((group) => group.key.startsWith(STATUS_GROUP_PREFIX))) return groups;
  const present = new Set(groups.map((group) => group.key));
  const empty = statuses
    .filter((status) => !present.has(`${STATUS_GROUP_PREFIX}${status.id}`))
    .map((status) => ({
      key: `${STATUS_GROUP_PREFIX}${status.id}`,
      label: status.name,
      category: status.category,
      items: [] as Item[],
    }));
  if (empty.length === 0) return groups;
  const ranks = new Map(
    statuses.map((status) => [`${STATUS_GROUP_PREFIX}${status.id}`, statusRank(status)]),
  );
  // A status whose row is gone has no rank and stays last.
  const rankOf = (group: ViewGroup<Item>) => ranks.get(group.key) ?? Number.MAX_SAFE_INTEGER;
  return [...groups, ...empty].sort((a, b) => rankOf(a) - rankOf(b));
}
