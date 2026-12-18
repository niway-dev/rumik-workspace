// The filter bar as data: which fields it offers, what each can be set to and what is selected.
// Pure, so the web and the desktop bar list the same options and write the same filters.
import type { ViewFiltersV1 } from "./filters";
import { setFilterValues } from "./view-display";

export type FilterBarField = Exclude<keyof ViewFiltersV1, "v" | "teams">;

export type StatusCategoryHint =
  | "backlog"
  | "unstarted"
  | "started"
  | "review"
  | "completed"
  | "canceled";

/**
 * One value the bar offers. `category` and `color` are hints for the glyph the UI draws next to
 * the name (a status ring, a label dot); the domain stays UI-free and only passes the data on.
 */
export type FilterOption = {
  value: string;
  label: string;
  category?: StatusCategoryHint;
  color?: string;
};
export type FilterGroupSpec = {
  field: FilterBarField;
  label: string;
  options: FilterOption[];
  /** Option values, as strings (a priority is `"1"`). */
  selected: string[];
};

/** Names the bar can offer; the screen fills them from its replica. */
export type FilterOptions = {
  statuses: readonly { id: string; name: string; category?: StatusCategoryHint }[];
  members: readonly { id: string; name: string }[];
  labels: readonly { id: string; name: string; color?: string }[];
  projects: readonly { id: string; name: string }[];
};

const CATEGORY_LABELS: [string, string][] = [
  ["backlog", "Backlog"],
  ["unstarted", "Unstarted"],
  ["started", "Started"],
  ["review", "In review"],
  ["completed", "Completed"],
  ["canceled", "Canceled"],
];
const PRIORITY_LABELS: [string, string][] = [
  ["1", "Urgent"],
  ["2", "High"],
  ["3", "Medium"],
  ["4", "Low"],
  ["0", "No priority"],
];
const DUE_LABELS: [string, string][] = [
  ["overdue", "Overdue"],
  ["today", "Today"],
  ["tomorrow", "Tomorrow"],
  ["thisWeek", "This week"],
  ["none", "No due date"],
];
const LEASE_LABELS: [string, string][] = [
  ["active", "Held by an agent"],
  ["none", "Not held"],
];

const asOptions = (pairs: [string, string][]): FilterOption[] =>
  pairs.map(([value, label]) => ({ value, label }));
const named = (
  rows: readonly { id: string; name: string; category?: StatusCategoryHint; color?: string }[],
): FilterOption[] =>
  rows.map((row) => ({
    value: row.id,
    label: row.name,
    ...(row.category === undefined ? {} : { category: row.category }),
    ...(row.color === undefined ? {} : { color: row.color }),
  }));
const categoryOptions = (): FilterOption[] =>
  CATEGORY_LABELS.map(([value, label]) => ({
    value,
    label,
    category: value as StatusCategoryHint,
  }));

/** A selected value with no option (a deleted label) stays listed so it can be unchecked. */
const withSelected = (options: FilterOption[], selected: string[]): FilterOption[] => {
  const known = new Set(options.map((option) => option.value));
  return [
    ...options,
    ...selected.filter((value) => !known.has(value)).map((value) => ({ value, label: value })),
  ];
};

export function filterGroupsOf(filters: ViewFiltersV1, names: FilterOptions): FilterGroupSpec[] {
  const asStrings = (values: readonly (string | number)[] | undefined) =>
    (values ?? []).map(String);
  const group = (
    field: FilterBarField,
    label: string,
    options: FilterOption[],
  ): FilterGroupSpec => {
    const selected = asStrings(filters[field]);
    return { field, label, options: withSelected(options, selected), selected };
  };
  return [
    group("statusCategory", "Status type", categoryOptions()),
    group("statusIds", "Status", named(names.statuses)),
    group("assignee", "Assignee", [
      { value: "me", label: "Me" },
      { value: "none", label: "Unassigned" },
      ...named(names.members),
    ]),
    group("priority", "Priority", asOptions(PRIORITY_LABELS)),
    group("labels", "Label", named(names.labels)),
    group("project", "Project", [{ value: "none", label: "No project" }, ...named(names.projects)]),
    group("due", "Due", asOptions(DUE_LABELS)),
    group("lease", "Agent lease", asOptions(LEASE_LABELS)),
  ];
}

/** `filters` with one bar field set to these option values; none removes the field. */
export function applyFilterGroup(
  filters: ViewFiltersV1,
  field: FilterBarField,
  selected: readonly string[],
): ViewFiltersV1 {
  return setFilterValues(
    filters,
    field,
    field === "priority" ? selected.map(Number) : [...selected],
  );
}
