// Getting started: the closed list of checklist items and roles, the stored shape, the patch the
// server merges and the view Home renders. Exposed as `@rumik/domain/onboarding`.
import { z } from "zod";

/** The checklist items, in their default order. */
export const CHECKLIST_ITEMS = [
  "workspace",
  "teams",
  "invite",
  "keys",
  "issue",
  "agent",
  "github",
] as const;
export type ChecklistItemId = (typeof CHECKLIST_ITEMS)[number];

/** "What do you do?" on the Welcome step. Only used to order the open items. */
export const MEMBER_ROLES = ["engineering", "design", "product", "leadership", "other"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** What a member's `memberPrefs.gettingStarted` holds. */
export type GettingStarted = {
  role?: MemberRole;
  /** Items the member finished, in the order they finished them. */
  done: ChecklistItemId[];
  /** Items the member skipped in the first-run flow and has not finished since. */
  skipped: ChecklistItemId[];
  /** The member hid the card on Home. */
  hidden: boolean;
  /** The member dismissed the empty board tips. */
  boardTipsDone: boolean;
  /** When the first-run flow seeded the object, in ms. */
  startedAt: number;
};

const itemSchema = z.enum(CHECKLIST_ITEMS);

/** A write: `done` and `skipped` add to the stored lists, the rest overwrite. */
export const gettingStartedPatchSchema = z
  .object({
    role: z.enum(MEMBER_ROLES).nullable().optional(),
    done: z.array(itemSchema).max(CHECKLIST_ITEMS.length).optional(),
    skipped: z.array(itemSchema).max(CHECKLIST_ITEMS.length).optional(),
    hidden: z.boolean().optional(),
    boardTipsDone: z.boolean().optional(),
  })
  .strict();
export type GettingStartedPatch = z.infer<typeof gettingStartedPatchSchema>;

const storedSchema = z.object({
  role: z.enum(MEMBER_ROLES).optional(),
  done: z.array(itemSchema),
  skipped: z.array(itemSchema),
  hidden: z.boolean(),
  boardTipsDone: z.boolean(),
  startedAt: z.number(),
});

/**
 * Reads a stored value, or `null` when there is none (or it is not an object). Ids this build does
 * not know are dropped rather than the whole object; because the server merges onto what this
 * returns, a write from an older server build drops them from the stored row too. The server and its
 * domain deploy together, so that only happens across a rollback.
 */
export function readGettingStarted(raw: unknown): GettingStarted | null {
  if (raw === null || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const known = (list: unknown): ChecklistItemId[] =>
    Array.isArray(list)
      ? list.filter((id): id is ChecklistItemId => itemSchema.safeParse(id).success)
      : [];
  const parsed = storedSchema.safeParse({
    ...value,
    done: known(value.done),
    skipped: known(value.skipped),
    hidden: value.hidden === true,
    boardTipsDone: value.boardTipsDone === true,
    startedAt: typeof value.startedAt === "number" ? value.startedAt : 0,
    role: MEMBER_ROLES.includes(value.role as MemberRole) ? value.role : undefined,
  });
  return parsed.success ? parsed.data : null;
}

const union = <T>(current: readonly T[], added: readonly T[] | undefined): T[] => {
  const next = [...current];
  for (const id of added ?? []) if (!next.includes(id)) next.push(id);
  return next;
};

/**
 * The one merge, run by the server on write and by the client for its optimistic row, so both
 * agree. `done` and `skipped` are unions, so two devices ticking different items both land; an item
 * that is done leaves `skipped`. The first write seeds the object and stamps `startedAt`.
 */
export function applyGettingStartedPatch(
  current: GettingStarted | null,
  patch: GettingStartedPatch,
  now: number,
): GettingStarted {
  const base: GettingStarted = current ?? {
    done: [],
    skipped: [],
    hidden: false,
    boardTipsDone: false,
    startedAt: now,
  };
  const done = union(base.done, patch.done);
  const skipped = union(base.skipped, patch.skipped).filter((id) => !done.includes(id));
  const next: GettingStarted = {
    done,
    skipped,
    hidden: patch.hidden ?? base.hidden,
    boardTipsDone: patch.boardTipsDone ?? base.boardTipsDone,
    startedAt: base.startedAt,
  };
  const role = patch.role === undefined ? base.role : (patch.role ?? undefined);
  if (role !== undefined) next.role = role;
  return next;
}

/** Open items each role meets first; the rest keep the default order. */
const ROLE_FIRST: Record<MemberRole, readonly ChecklistItemId[]> = {
  engineering: ["agent", "github", "keys"],
  design: ["issue", "invite"],
  product: ["invite", "issue"],
  leadership: ["invite", "agent"],
  other: [],
};

/** The items in display order: done items first (default order), then the open ones, role first. */
export function orderItems(state: GettingStarted): ChecklistItemId[] {
  const first = ROLE_FIRST[state.role ?? "other"];
  const open = CHECKLIST_ITEMS.filter((id) => !state.done.includes(id));
  const rank = (id: ChecklistItemId) => {
    const at = first.indexOf(id);
    return at === -1 ? first.length + CHECKLIST_ITEMS.indexOf(id) : at;
  };
  const done = CHECKLIST_ITEMS.filter((id) => state.done.includes(id));
  return [...done, ...open.sort((a, b) => rank(a) - rank(b))];
}

export type ChecklistRow = { id: ChecklistItemId; done: boolean; skipped: boolean };

export type ChecklistView = {
  rows: ChecklistRow[];
  doneCount: number;
  total: number;
  complete: boolean;
  /** Items seen as done in live data but not stored yet: write them so they stay done. */
  toLatch: ChecklistItemId[];
};

/**
 * What Home renders: the stored progress plus what live data shows (`derived`), and which of the
 * derived items still need writing so a later delete cannot reopen them.
 */
export function checklistView(
  state: GettingStarted,
  derived: Partial<Record<ChecklistItemId, boolean>> = {},
): ChecklistView {
  const toLatch = CHECKLIST_ITEMS.filter((id) => derived[id] === true && !state.done.includes(id));
  const merged =
    toLatch.length === 0 ? state : applyGettingStartedPatch(state, { done: toLatch }, 0);
  const rows = orderItems(merged).map((id) => ({
    id,
    done: merged.done.includes(id),
    skipped: merged.skipped.includes(id),
  }));
  const doneCount = rows.filter((row) => row.done).length;
  return {
    rows,
    doneCount,
    total: CHECKLIST_ITEMS.length,
    complete: doneCount === CHECKLIST_ITEMS.length,
    toLatch,
  };
}
