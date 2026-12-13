// The closed, versioned filter schema of a saved view, plus its display settings.
// Filters are data, not code: one pure evaluator (`evaluate.ts`) is shared by web, desktop and agents.
import { z } from "zod";

export const STATUS_CATEGORIES = [
  "backlog",
  "unstarted",
  "started",
  "review",
  "completed",
  "canceled",
] as const;
export const OPEN_STATUS_CATEGORIES = ["backlog", "unstarted", "started", "review"] as const;
export const DUE_TOKENS = ["overdue", "today", "tomorrow", "thisWeek", "none"] as const;
export const LEASE_TOKENS = ["active", "none"] as const;
/** Tokens that stand in for an id in `assignee` (`me`, `none`) and in `project` (`none`). */
export const ASSIGNEE_TOKENS = ["me", "none"] as const;
export const PROJECT_TOKENS = ["none"] as const;
export const VIEW_LAYOUTS = ["list", "board", "calendar"] as const;
export const VIEW_GROUP_BYS = ["status", "assignee", "priority", "project", "none"] as const;
export const VIEW_ORDER_BYS = ["manual", "priority", "dueDate", "updatedAt", "createdAt"] as const;
export const VIEW_FIELDS = [
  "key",
  "priority",
  "status",
  "assignee",
  "labels",
  "project",
  "dueDate",
  "lease",
] as const;

/** Most pins a member can hold. */
export const MAX_PINS = 50;
/** Most entries in any one filter array. */
export const MAX_FILTER_ARRAY_LENGTH = 200;

export type StatusCategory = (typeof STATUS_CATEGORIES)[number];
export type DueToken = (typeof DUE_TOKENS)[number];
export type LeaseToken = (typeof LEASE_TOKENS)[number];
export type ViewLayout = (typeof VIEW_LAYOUTS)[number];
export type ViewGroupBy = (typeof VIEW_GROUP_BYS)[number];
export type ViewOrderBy = (typeof VIEW_ORDER_BYS)[number];
export type ViewField = (typeof VIEW_FIELDS)[number];

const ids = z.array(z.string().min(1)).max(MAX_FILTER_ARRAY_LENGTH);

/**
 * Filter v1. Every field is optional: an absent field does not filter. Fields combine with AND, the
 * entries inside one field with OR. A present but EMPTY array matches nothing; it is never treated
 * as absent.
 */
export const viewFiltersV1Schema = z.strictObject({
  v: z.literal(1),
  /** Team ids. */
  teams: ids.optional(),
  statusCategory: z.array(z.enum(STATUS_CATEGORIES)).max(MAX_FILTER_ARRAY_LENGTH).optional(),
  statusIds: ids.optional(),
  /** Member ids, or the tokens `me` and `none`. */
  assignee: ids.optional(),
  priority: z.array(z.int().min(0).max(4)).max(MAX_FILTER_ARRAY_LENGTH).optional(),
  /** Label ids; an issue matches when it has ANY of them. */
  labels: ids.optional(),
  /** Project ids, or the token `none`. */
  project: ids.optional(),
  due: z.array(z.enum(DUE_TOKENS)).max(MAX_FILTER_ARRAY_LENGTH).optional(),
  lease: z.array(z.enum(LEASE_TOKENS)).max(MAX_FILTER_ARRAY_LENGTH).optional(),
});
export type ViewFiltersV1 = z.infer<typeof viewFiltersV1Schema>;

export const viewDisplaySchema = z
  .strictObject({
    layout: z.enum(VIEW_LAYOUTS),
    groupBy: z.enum(VIEW_GROUP_BYS),
    orderBy: z.enum(VIEW_ORDER_BYS),
    fields: z
      .array(z.enum(VIEW_FIELDS))
      .refine((fields) => new Set(fields).size === fields.length, "fields must be unique")
      .optional(),
  })
  .refine((display) => display.layout !== "board" || display.groupBy === "status", {
    message: "the board layout requires groupBy status",
    path: ["groupBy"],
  });
export type ViewDisplay = z.infer<typeof viewDisplaySchema>;

export type ParseViewFiltersResult =
  | { ok: true; filters: ViewFiltersV1 }
  | { ok: false; reason: "unsupported-version" | "invalid" };

/**
 * Parses stored filters. `unsupported-version` means an object whose `v` is a number greater than 1
 * (written by a newer build: keep the row, do not show it). Everything else that fails is `invalid`.
 */
export function parseViewFilters(raw: unknown): ParseViewFiltersResult {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const version = (raw as { v?: unknown }).v;
    if (typeof version === "number" && Number.isInteger(version) && version > 1) {
      return { ok: false, reason: "unsupported-version" };
    }
  }
  const parsed = viewFiltersV1Schema.safeParse(raw);
  return parsed.success ? { ok: true, filters: parsed.data } : { ok: false, reason: "invalid" };
}

export type FilterIds = {
  teams: string[];
  statusIds: string[];
  assignee: string[];
  labels: string[];
  project: string[];
};

const unique = (values: readonly string[] | undefined, skip: readonly string[] = []): string[] => [
  ...new Set((values ?? []).filter((value) => !skip.includes(value))),
];

/** The real ids a filter names (the `me` and `none` tokens excluded), de-duplicated in order. */
export function collectFilterIds(filters: ViewFiltersV1): FilterIds {
  return {
    teams: unique(filters.teams),
    statusIds: unique(filters.statusIds),
    assignee: unique(filters.assignee, ASSIGNEE_TOKENS),
    labels: unique(filters.labels),
    project: unique(filters.project, PROJECT_TOKENS),
  };
}
