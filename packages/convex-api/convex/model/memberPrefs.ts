import {
  applyGettingStartedPatch,
  gettingStartedPatchSchema,
  readGettingStarted,
  type GettingStartedPatch,
} from "@rumik/domain/onboarding";
import { scopeKey } from "@rumik/domain/scope";
import {
  defaultViewRefSchema,
  MAX_PINS,
  pinRefSchema,
  type DefaultViewRef,
  type PinRef,
} from "@rumik/domain/views";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { requireMemberActor } from "./access";
import { requireLogicalId, type WriteCtx } from "./shared";
import { validateTimezone } from "./validation";

type Prefs = Doc<"memberPrefs">;

export type MemberPrefsPatch = {
  autoStartOnBranchCopy?: boolean;
  /** An IANA zone name; `null` clears it. */
  timezone?: string | null;
  /** 1 Monday to 7 Sunday; `null` clears it. */
  weekStartsOn?: number | null;
  /** The whole ordered list, replacing the stored one. */
  pins?: unknown[];
  /** Team id to view ref, merged by key; `null` removes a key. */
  defaultViewsByTeam?: Record<string, unknown>;
  /** Getting started progress: `done` and `skipped` add to the stored lists, the rest overwrite. */
  gettingStarted?: unknown;
  /**
   * The branch-copy migration sends its old per-device value with this: the toggle is written only
   * while no value is stored, so a device that has not caught up cannot overwrite another's choice.
   */
  ifUnset?: boolean;
};

/** Teams a member can set a default for; the row is part of every `user:` bootstrap. */
const MAX_DEFAULT_TEAMS = 200;

function parsePins(raw: unknown[]): PinRef[] {
  if (raw.length > MAX_PINS) {
    throw appError("VALIDATION", `At most ${MAX_PINS} pins`, { field: "pins" });
  }
  const pins: PinRef[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const parsed = pinRefSchema.safeParse(entry);
    if (!parsed.success) throw appError("VALIDATION", "A pin is not valid", { field: "pins" });
    const key = JSON.stringify(parsed.data);
    if (seen.has(key)) throw appError("VALIDATION", "A pin appears twice", { field: "pins" });
    seen.add(key);
    pins.push(parsed.data);
  }
  return pins;
}

function parseGettingStarted(raw: unknown): GettingStartedPatch {
  const parsed = gettingStartedPatchSchema.safeParse(raw);
  if (!parsed.success) {
    throw appError("VALIDATION", "Getting started progress is not valid", {
      field: "gettingStarted",
    });
  }
  return parsed.data;
}

function mergeDefaults(
  current: Record<string, DefaultViewRef>,
  patch: Record<string, unknown>,
): Record<string, DefaultViewRef> {
  const next = { ...current };
  for (const [teamId, value] of Object.entries(patch)) {
    requireLogicalId(teamId, "defaultViewsByTeam");
    if (value === null) {
      delete next[teamId];
      continue;
    }
    const parsed = defaultViewRefSchema.safeParse(value);
    if (!parsed.success) {
      throw appError("VALIDATION", "A default view is not valid", { field: "defaultViewsByTeam" });
    }
    if (
      parsed.data.kind === "preset" &&
      parsed.data.teamId !== undefined &&
      parsed.data.teamId !== teamId
    ) {
      throw appError("VALIDATION", "A default preset names another team", {
        field: "defaultViewsByTeam",
      });
    }
    next[teamId] = parsed.data;
  }
  if (Object.keys(next).length > MAX_DEFAULT_TEAMS) {
    throw appError("VALIDATION", `At most ${MAX_DEFAULT_TEAMS} default views`, {
      field: "defaultViewsByTeam",
    });
  }
  return next;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The only writer of `memberPrefs`: one row per member whose id is the member id. The server finds
 * it by (`workspaceId`, `memberId`) and inserts it (a `create`) or patches it (an `update`), so two
 * devices writing for the first time at once leave one row. `pins` is replaced whole and
 * `defaultViewsByTeam` merges by key. A pin or default whose target is gone is kept: it is hidden
 * on read, and returns when access does.
 */
export async function updateMemberPrefs(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string } & MemberPrefsPatch,
): Promise<null> {
  requireMemberActor(access);
  const member = access.member;
  const scope = scopeKey.user(member.id);

  // A retry finds its first call, whether that call inserted the row or patched it.
  const earlier = await ctx.sys.db
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", input.operationId))
    .first();
  if (earlier !== null) {
    if (
      earlier.workspaceId !== access.workspaceId ||
      earlier.rootKind !== "memberPrefs" ||
      earlier.rootId !== member.id
    ) {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    return null;
  }
  requireLogicalId(input.operationId, "operationId");

  if (typeof input.timezone === "string") validateTimezone(input.timezone);
  if (
    typeof input.weekStartsOn === "number" &&
    !(Number.isInteger(input.weekStartsOn) && input.weekStartsOn >= 1 && input.weekStartsOn <= 7)
  ) {
    throw appError("VALIDATION", "weekStartsOn must be 1 (Monday) to 7 (Sunday)", {
      field: "weekStartsOn",
    });
  }
  const pins = input.pins === undefined ? undefined : parsePins(input.pins);
  const gettingStarted =
    input.gettingStarted === undefined ? undefined : parseGettingStarted(input.gettingStarted);

  const row: Prefs | null = await ctx.db
    .query("memberPrefs")
    .withIndex("by_ws_member", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("memberId", member.id),
    )
    .first();
  const now = Date.now();

  if (row === null) {
    const defaults =
      input.defaultViewsByTeam === undefined ? {} : mergeDefaults({}, input.defaultViewsByTeam);
    const created = {
      id: member.id,
      workspaceId: access.workspaceId,
      scopeKey: scope,
      rev: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: access.actor,
      memberId: member.id,
      ...(input.autoStartOnBranchCopy === undefined
        ? {}
        : { autoStartOnBranchCopy: input.autoStartOnBranchCopy }),
      ...(typeof input.timezone === "string" ? { timezone: input.timezone } : {}),
      ...(typeof input.weekStartsOn === "number" ? { weekStartsOn: input.weekStartsOn } : {}),
      pins: pins ?? [],
      defaultViewsByTeam: defaults,
      ...(gettingStarted === undefined
        ? {}
        : { gettingStarted: applyGettingStartedPatch(null, gettingStarted, now) }),
    };
    await ctx.db.insert("memberPrefs", created);
    await ctx.sys.appendOperation({
      operationId: input.operationId,
      kind: "create",
      scopeKey: scope,
      rootKind: "memberPrefs",
      rootId: member.id,
      rootRev: 1,
      entityKind: "memberPrefs",
      entityId: member.id,
      patch: created,
    });
    return null;
  }

  const set: Partial<Prefs> = {};
  const patch: Record<string, unknown> = {};
  if (
    input.autoStartOnBranchCopy !== undefined &&
    input.autoStartOnBranchCopy !== row.autoStartOnBranchCopy &&
    !(input.ifUnset === true && row.autoStartOnBranchCopy !== undefined)
  ) {
    set.autoStartOnBranchCopy = input.autoStartOnBranchCopy;
    patch.autoStartOnBranchCopy = input.autoStartOnBranchCopy;
  }
  if (input.timezone !== undefined && input.timezone !== (row.timezone ?? null)) {
    set.timezone = input.timezone ?? undefined;
    patch.timezone = input.timezone;
  }
  if (input.weekStartsOn !== undefined && input.weekStartsOn !== (row.weekStartsOn ?? null)) {
    set.weekStartsOn = input.weekStartsOn ?? undefined;
    patch.weekStartsOn = input.weekStartsOn;
  }
  if (pins !== undefined && !same(pins, row.pins)) {
    set.pins = pins;
    patch.pins = pins;
  }
  if (input.defaultViewsByTeam !== undefined) {
    const merged = mergeDefaults(
      row.defaultViewsByTeam as Record<string, DefaultViewRef>,
      input.defaultViewsByTeam,
    );
    if (!same(merged, row.defaultViewsByTeam)) {
      set.defaultViewsByTeam = merged;
      patch.defaultViewsByTeam = merged;
    }
  }
  if (gettingStarted !== undefined) {
    const merged = applyGettingStartedPatch(
      readGettingStarted(row.gettingStarted),
      gettingStarted,
      now,
    );
    // Key order is not part of the value: compare sorted entries, so a no-op writes nothing.
    const sorted = (value: unknown) =>
      value === undefined
        ? undefined
        : Object.entries(value as object).sort(([a], [b]) => (a < b ? -1 : 1));
    if (!same(sorted(merged), sorted(row.gettingStarted))) {
      set.gettingStarted = merged;
      patch.gettingStarted = merged;
    }
  }
  if (Object.keys(patch).length === 0) return null;

  const rev = row.rev + 1;
  await ctx.db.patch(row._id, { ...set, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: scope,
    rootKind: "memberPrefs",
    rootId: member.id,
    rootRev: rev,
    entityKind: "memberPrefs",
    entityId: member.id,
    patch,
  });
  return null;
}
