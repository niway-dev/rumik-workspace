import { scopeKey } from "@rumik/domain/scope";
import { v, type Infer } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { operatorAuditActor, writeAuditEvent } from "./lib/auditLog";
import { newBudget, type Budget } from "./lib/batchBudget";
import { appError } from "./lib/errors";
import {
  anonymiseMember,
  authRows,
  deleteAuthRow,
  PERSON_SOURCES,
  positionValidator,
  type AuthModel,
  type Membership,
  type Subject,
  type Target,
} from "./lib/personManifest";
import { DELETED_AGENT_NAME, deletedUserId } from "./lib/personRedaction";
import { cancelJob } from "./lib/workspacePurge";
import { findWorkspaceById } from "./workspaceDeletion";

// See docs/features/data-export-and-deletion.md.

declare const process: { env: Record<string, string | undefined> };

const PAGE_BYTES = 4 * 1024 * 1024;
const SESSION_PAGE = 200;
const PLACE_PAGE = 100;
const MAX_SESSION_TOKENS = 8000;

export type Place = { workspaceId: string; memberId?: string };

function tokenIdentifierOf(userId: string): string {
  const site = process.env.CONVEX_SITE_URL?.trim();
  if (!site) throw new Error("CONVEX_SITE_URL is not set on this deployment");
  return `${site}|${userId}`;
}

export const normaliseEmail = (email: string) => email.trim().toLowerCase();

export function requireEmail(email: string): string {
  const normalised = normaliseEmail(email);
  if (normalised === "") throw appError("VALIDATION", "Name the account's email");
  return normalised;
}

type AuthUser = {
  _id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  createdAt: number;
};

export async function findUserByEmail(ctx: ActionCtx | QueryCtx, email: string) {
  return (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: email }],
  })) as AuthUser | null;
}

async function findUserById(ctx: QueryCtx, userId: string) {
  return (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "_id", value: userId }],
  })) as AuthUser | null;
}

export async function findTombstone(db: QueryCtx["db"], userId: string) {
  return await db
    .query("accountDeletions")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
}

async function belongsToAnotherAccount(ctx: QueryCtx, member: Doc<"members">, userId: string) {
  const owner = member.userId.slice(member.userId.lastIndexOf("|") + 1);
  if (owner === userId) return false;
  return (await findUserById(ctx, owner)) !== null;
}

// Keep this filter: docs/features/data-export-and-deletion.md
export async function findMemberships(ctx: QueryCtx, userId: string, email: string | null) {
  const byUser = await ctx.db
    .query("members")
    .withIndex("by_user", (q) => q.eq("userId", tokenIdentifierOf(userId)))
    .collect();
  const found = new Map<string, Doc<"members">>();
  for (const member of byUser) found.set(member.id, member);
  if (email === null || email === "") return [...found.values()];
  const byEmail = await ctx.db
    .query("members")
    .withIndex("by_email", (q) => q.eq("email", email))
    .collect();
  for (const member of byEmail) {
    if (found.has(member.id) || (await belongsToAnotherAccount(ctx, member, userId))) continue;
    found.set(member.id, member);
  }
  return [...found.values()];
}

async function findPlaces(ctx: QueryCtx, userId: string, email: string | null): Promise<Place[]> {
  const places: Place[] = (await findMemberships(ctx, userId, email)).map((member) => ({
    workspaceId: member.workspaceId,
    memberId: member.id,
  }));
  if (email === null) return places;
  const known = new Set(places.map((place) => place.workspaceId));
  const invitations = await ctx.db
    .query("invitations")
    .withIndex("by_email", (q) => q.eq("email", email))
    .collect();
  for (const { workspaceId } of invitations) {
    if (known.has(workspaceId)) continue;
    known.add(workspaceId);
    places.push({ workspaceId });
  }
  return places;
}

async function assertOwnsNothing(ctx: QueryCtx, userId: string, email: string | null) {
  const owned: string[] = [];
  for (const member of await findMemberships(ctx, userId, email)) {
    if (member.role !== "owner" || member.status === "removed") continue;
    const workspace = await findWorkspaceById(ctx.db, member.workspaceId);
    if (workspace !== null) owned.push(workspace.slug);
  }
  if (owned.length === 0) return;
  const names = owned.sort().join(", ");
  throw appError(
    "CONFLICT",
    `This account owns: ${names}. Hand each one over or delete it before deleting the account.`,
  );
}

const tokensOf = (sessions: readonly { token?: string }[]) =>
  sessions.flatMap((session) => (session.token === undefined ? [] : [session.token]));

const sessionsOf = (ctx: QueryCtx, userId: string) =>
  authRows(ctx, "session", [{ field: "userId", value: userId }]);

async function sessionTokensOf(ctx: QueryCtx, userId: string): Promise<string[]> {
  const sessions = sessionsOf(ctx, userId);
  const tokens: string[] = [];
  let cursor: string | null = null;
  while (tokens.length < MAX_SESSION_TOKENS) {
    const page = await sessions.paginate({ numItems: SESSION_PAGE, cursor });
    tokens.push(...tokensOf(page.page));
    if (page.isDone) break;
    cursor = page.continueCursor;
  }
  return tokens;
}

async function subjectOf(
  ctx: QueryCtx,
  userId: string,
  tombstone: Doc<"accountDeletions"> | null,
  fallbackEmail?: string,
): Promise<Subject> {
  const user = await findUserById(ctx, userId);
  const email = normaliseEmail(user?.email ?? fallbackEmail ?? "");
  return {
    userId,
    tokenIdentifier: tokenIdentifierOf(userId),
    email: email === "" ? null : email,
    sessionTokens: tombstone?.sessionTokens ?? (await sessionTokensOf(ctx, userId)),
  };
}

async function agentNamesOnlyTheirs(
  ctx: QueryCtx,
  workspaceId: string,
  memberId: string,
  names: ReadonlySet<string>,
) {
  const theirs = new Set<string>();
  for (const name of names) {
    if (name === DELETED_AGENT_NAME) continue;
    const somebodyElses = await ctx.db
      .query("agents")
      .withIndex("by_ws_name", (q) => q.eq("workspaceId", workspaceId).eq("name", name))
      .filter((q) => q.neq(q.field("delegatingMemberId"), memberId))
      .first();
    if (somebodyElses === null) theirs.add(name);
  }
  return theirs;
}

async function membershipOf(ctx: QueryCtx, subject: Subject, place: Place): Promise<Target> {
  const { workspaceId, memberId } = place;
  if (memberId === undefined) return { subject, workspaceId };
  const workspace = await findWorkspaceById(ctx.db, workspaceId);
  const agents = await ctx.db
    .query("agents")
    .withIndex("by_ws_member", (q) =>
      q.eq("workspaceId", workspaceId).eq("delegatingMemberId", memberId),
    )
    .collect();
  const identities = await ctx.db
    .query("externalIdentities")
    .withIndex("by_ws_member", (q) => q.eq("workspaceId", workspaceId).eq("memberId", memberId))
    .collect();
  return {
    subject,
    workspaceId,
    memberId,
    userScope: scopeKey.user(memberId),
    purging: workspace === null || workspace.deletion?.purgingAt !== undefined,
    agentIds: new Set(agents.map((agent) => agent.id)),
    agentNames: await agentNamesOnlyTheirs(
      ctx,
      workspaceId,
      memberId,
      new Set(agents.map((agent) => agent.name)),
    ),
    identityIds: new Set(identities.map((identity) => identity.id)),
  } satisfies Membership;
}

function sourcesFor(place: Place | null) {
  return PERSON_SOURCES.filter(({ source }) => {
    if (place === null) return source.level === "account";
    if (source.level === "workspace") return true;
    return source.level === "member" && place.memberId !== undefined;
  });
}

const positionArgs = v.object({
  target: v.number(),
  source: v.string(),
  cursor: v.union(v.string(), v.null()),
  found: v.number(),
  root: v.optional(v.object({ id: v.string(), at: positionValidator })),
});

type Position = Infer<typeof positionArgs>;

const startOf = (places: readonly Place[], target: number, found: number): Position => ({
  target,
  source: sourcesFor(target === 0 ? null : places[target - 1]!)[0]!.id,
  cursor: null,
  found,
});

async function eraseTarget(
  ctx: MutationCtx,
  on: Target,
  place: Place | null,
  from: Position,
  budget: Budget,
): Promise<{ next: Position | null; found: number }> {
  const sources = sourcesFor(place);
  let index = Math.max(
    0,
    sources.findIndex((entry) => entry.id === from.source),
  );
  let { cursor, found, root } = from;
  let acted = false;
  const stop = (next: Partial<Position> = {}) => ({
    next: { target: from.target, source: sources[index]!.id, cursor, found, ...next },
    found,
  });

  const erase = async (entry: (typeof sources)[number], row: { _id: string }) => {
    budget.read(row);
    const resume = root?.id === row._id ? root.at : undefined;
    const unfinished = await entry.source.erase!(ctx, row as never, on as never, {
      budget,
      resume,
    });
    acted = true;
    found += 1;
    return unfinished ?? null;
  };

  for (; index < sources.length; index += 1, cursor = null) {
    const entry = sources[index]!;
    const { source } = entry;
    if (source.erase === undefined) continue;
    if (acted && budget.spent()) return stop();

    if (source.walk) {
      const page = await source.rows(ctx, on as never).paginate({
        numItems: source.limit,
        cursor,
        maximumBytesRead: PAGE_BYTES,
      } as never);
      for (const row of page.page as { _id: string }[]) {
        budget.read(row);
        if (!(await source.matches(ctx, row as never, on as never))) continue;
        if (acted && budget.spent()) return stop();
        await erase(entry, row);
      }
      if (!page.isDone) return stop({ cursor: page.continueCursor });
      cursor = null;
      index += 1;
      if (index < sources.length) return stop();
      break;
    }

    for (;;) {
      const rows = (await source.rows(ctx, on as never).take(source.limit)) as { _id: string }[];
      let matched = false;
      for (const row of rows) {
        if (!(await source.matches(ctx, row as never, on as never))) continue;
        matched = true;
        if (acted && budget.spent()) return stop();
        const unfinished = await erase(entry, row);
        if (unfinished !== null) return stop({ root: { id: row._id, at: unfinished } });
      }
      if (!matched) break;
    }
    root = undefined;
  }
  return { next: null, found };
}

async function finish(ctx: MutationCtx, tombstone: Doc<"accountDeletions">) {
  const { userId } = tombstone;
  await deleteSignIns(ctx, userId, ["session", "account", "twoFactor"]);
  if ((await findUserById(ctx, userId)) !== null) {
    await deleteAuthRow(ctx, "user", "_id", userId);
  }
  await ctx.db.patch(tombstone._id, {
    completedAt: Date.now(),
    sessionTokens: [],
    jobId: undefined,
  });
  await writeAuditEvent(ctx.db, {
    action: "account.deleted",
    actor: { kind: "system", id: "system" },
    target: { kind: "account", id: userId },
    outcome: "success",
  });
}

async function deleteSignIns(ctx: MutationCtx, userId: string, models: readonly AuthModel[]) {
  for (const model of models) {
    const rows = await authRows(ctx, model, [{ field: "userId", value: userId }]).take(200);
    for (const row of rows) await deleteAuthRow(ctx, model, "_id", row._id);
  }
}

async function closeSessions(ctx: MutationCtx, tombstone: Doc<"accountDeletions">) {
  const sessions = await sessionsOf(ctx, tombstone.userId).take(SESSION_PAGE);
  if (sessions.length === 0) return false;
  for (const session of sessions) await deleteAuthRow(ctx, "session", "_id", session._id);
  const tokens = [...tombstone.sessionTokens, ...tokensOf(sessions)];
  await ctx.db.patch(tombstone._id, { sessionTokens: tokens.slice(-MAX_SESSION_TOKENS) });
  return true;
}

async function keepOneChain(
  ctx: MutationCtx,
  tombstone: Doc<"accountDeletions">,
  schedule: () => Promise<Id<"_scheduled_functions">>,
) {
  await cancelJob(ctx, tombstone.jobId);
  await ctx.db.patch(tombstone._id, { jobId: await schedule() });
}

type RevokeStep = { cursor?: string; index?: number };

const scheduleRevoke = (ctx: MutationCtx, tombstone: Doc<"accountDeletions">, step: RevokeStep) =>
  keepOneChain(ctx, tombstone, () =>
    ctx.scheduler.runAfter(0, internal.accountDeletion.revokeBatch, {
      userId: tombstone.userId,
      ...step,
    }),
  );

const scheduleErase = (ctx: MutationCtx, tombstone: Doc<"accountDeletions">, position: Position) =>
  keepOneChain(ctx, tombstone, () =>
    ctx.scheduler.runAfter(0, internal.accountDeletion.eraseBatch, {
      userId: tombstone.userId,
      position,
    }),
  );

async function addInvitedPlaces(
  ctx: MutationCtx,
  tombstone: Doc<"accountDeletions">,
  cursor: string | null,
) {
  const user = await findUserById(ctx, tombstone.userId);
  const email = normaliseEmail(user?.email ?? "");
  if (email === "") return { isDone: true, continueCursor: "" };
  const page = await ctx.db
    .query("invitations")
    .withIndex("by_email", (q) => q.eq("email", email))
    .paginate({ numItems: PLACE_PAGE, cursor });
  const known = new Set(tombstone.workspaces.map((place) => place.workspaceId));
  const added: Place[] = [];
  for (const { workspaceId } of page.page) {
    if (known.has(workspaceId)) continue;
    known.add(workspaceId);
    added.push({ workspaceId });
  }
  if (added.length > 0) {
    await ctx.db.patch(tombstone._id, { workspaces: [...tombstone.workspaces, ...added] });
  }
  return page;
}

async function revokeMember(ctx: MutationCtx, subject: Subject, place: Place) {
  if (place.memberId === undefined) return;
  const on = (await membershipOf(ctx, subject, place)) as Membership;
  const member = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", on.memberId))
    .first();
  if (member !== null && member.userId !== deletedUserId(on.memberId)) {
    await anonymiseMember(ctx, on, member);
  }
  for (const agentId of on.agentIds) {
    const keys = await ctx.db
      .query("agentKeys")
      .withIndex("by_ws_agent", (q) =>
        q.eq("workspaceId", place.workspaceId).eq("agentId", agentId),
      )
      .collect();
    for (const key of keys) {
      if (key.revokedAt === undefined) await ctx.db.patch(key._id, { revokedAt: Date.now() });
    }
  }
}

export const revokeBatch = internalMutation({
  args: { userId: v.string(), cursor: v.optional(v.string()), index: v.optional(v.number()) },
  handler: async (ctx, { userId, cursor, index }): Promise<null> => {
    const tombstone = await findTombstone(ctx.db, userId);
    if (tombstone === null || tombstone.completedAt !== undefined) return null;
    if (tombstone.revokedAt !== undefined) return null;
    if (await closeSessions(ctx, tombstone)) {
      await scheduleRevoke(ctx, tombstone, { cursor, index });
      return null;
    }
    if (index === undefined) {
      const page = await addInvitedPlaces(ctx, tombstone, cursor ?? null);
      await scheduleRevoke(
        ctx,
        tombstone,
        page.isDone ? { index: 0 } : { cursor: page.continueCursor },
      );
      return null;
    }
    const place = tombstone.workspaces[index];
    if (place !== undefined) {
      await revokeMember(ctx, await subjectOf(ctx, userId, tombstone), place);
      await scheduleRevoke(ctx, tombstone, { index: index + 1 });
      return null;
    }
    await ctx.db.patch(tombstone._id, { revokedAt: Date.now() });
    await scheduleErase(ctx, tombstone, startOf(tombstone.workspaces, 0, 0));
    return null;
  },
});

export const eraseBatch = internalMutation({
  args: { userId: v.string(), position: v.optional(positionArgs) },
  handler: async (
    ctx,
    { userId, position },
  ): Promise<{ status: "more" | "done" | "skipped"; next?: Position }> => {
    const tombstone = await findTombstone(ctx.db, userId);
    if (tombstone === null || tombstone.completedAt !== undefined) return { status: "skipped" };
    const places = tombstone.workspaces;
    const from = position ?? startOf(places, 0, 0);
    const place = from.target === 0 ? null : places[from.target - 1]!;
    const subject = await subjectOf(ctx, userId, tombstone);
    const on = place === null ? subject : await membershipOf(ctx, subject, place);
    const run = await eraseTarget(ctx, on, place, from, newBudget());

    let next = run.next;
    if (next === null && from.target < places.length) {
      next = startOf(places, from.target + 1, run.found);
    } else if (next === null && run.found > 0) {
      next = startOf(places, 0, 0);
    }
    if (next === null) {
      await finish(ctx, tombstone);
      return { status: "done" };
    }
    await scheduleErase(ctx, tombstone, next);
    return { status: "more", next };
  },
});

async function isRunning(ctx: MutationCtx, jobId: Doc<"accountDeletions">["jobId"]) {
  if (jobId === undefined) return false;
  const job = await ctx.db.system.get(jobId);
  return job !== null && (job.state.kind === "pending" || job.state.kind === "inProgress");
}

async function resume(ctx: MutationCtx, tombstone: Doc<"accountDeletions">) {
  if (tombstone.completedAt !== undefined) return;
  if (await isRunning(ctx, tombstone.jobId)) return;
  if (tombstone.revokedAt === undefined) await scheduleRevoke(ctx, tombstone, {});
  else await scheduleErase(ctx, tombstone, startOf(tombstone.workspaces, 0, 0));
}

async function openDeletion(ctx: MutationCtx, userId: string) {
  const user = await findUserById(ctx, userId);
  const email = user === null ? null : normaliseEmail(user.email);
  await assertOwnsNothing(ctx, userId, email);
  const workspaces = (await findMemberships(ctx, userId, email)).map((member) => ({
    workspaceId: member.workspaceId,
    memberId: member.id,
  }));
  const id = await ctx.db.insert("accountDeletions", {
    userId,
    requestedAt: Date.now(),
    sessionTokens: [],
    workspaces,
  });
  await deleteSignIns(ctx, userId, ["account", "twoFactor"]);
  await closeSessions(ctx, (await ctx.db.get(id))!);
  return (await ctx.db.get(id))!;
}

export const begin = internalMutation({
  args: { userId: v.string(), operatorEmail: v.optional(v.string()) },
  handler: async (ctx, { userId, operatorEmail }) => {
    let tombstone = await findTombstone(ctx.db, userId);
    if (tombstone === null) {
      tombstone = await openDeletion(ctx, userId);
      await writeAuditEvent(ctx.db, {
        action: "account.deletion_requested",
        actor: await operatorAuditActor(operatorEmail),
        target: { kind: "account", id: userId },
        outcome: "success",
      });
    }
    await resume(ctx, tombstone);
  },
});

export const resumeStopped = internalMutation({
  args: {},
  handler: async (ctx): Promise<null> => {
    const unfinished = await ctx.db
      .query("accountDeletions")
      .withIndex("by_completed", (q) => q.eq("completedAt", undefined))
      .collect();
    for (const tombstone of unfinished) await resume(ctx, tombstone);
    return null;
  },
});

export const isDeleting = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => (await findTombstone(ctx.db, userId)) !== null,
});

export const checkRequest = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    if ((await findTombstone(ctx.db, userId)) !== null) return;
    const user = await findUserById(ctx, userId);
    await assertOwnsNothing(ctx, userId, user === null ? null : normaliseEmail(user.email));
  },
});

export const reportSubject = internalQuery({
  args: { userId: v.string(), email: v.optional(v.string()) },
  handler: async (ctx, { userId, email }) => {
    const tombstone = await findTombstone(ctx.db, userId);
    const subject = await subjectOf(ctx, userId, tombstone, email);
    const places = tombstone?.workspaces ?? (await findPlaces(ctx, userId, subject.email));
    const status =
      tombstone === null
        ? ("none" as const)
        : tombstone.completedAt === undefined
          ? ("running" as const)
          : ("completed" as const);
    return { status, places };
  },
});

export const countPage = internalQuery({
  args: {
    userId: v.string(),
    email: v.optional(v.string()),
    place: v.union(
      v.null(),
      v.object({ workspaceId: v.string(), memberId: v.optional(v.string()) }),
    ),
    source: v.string(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args): Promise<{ count: number; cursor: string; isDone: boolean }> => {
    const tombstone = await findTombstone(ctx.db, args.userId);
    const subject = await subjectOf(ctx, args.userId, tombstone, args.email);
    const on = args.place === null ? subject : await membershipOf(ctx, subject, args.place);
    const { source } = PERSON_SOURCES.find((entry) => entry.id === args.source)!;
    const page = await source.rows(ctx, on as never).paginate({
      numItems: source.walk ? source.limit : 200,
      cursor: args.cursor,
      maximumBytesRead: PAGE_BYTES,
    } as never);
    let count = 0;
    for (const row of page.page) {
      if (await source.matches(ctx, row as never, on as never)) count += 1;
    }
    return { count, cursor: page.continueCursor, isDone: page.isDone };
  },
});

type Tally = { rows: Record<string, number>; total: number };
type Status = "none" | "running" | "completed";

async function tally(
  ctx: ActionCtx,
  userId: string,
  email: string | undefined,
): Promise<Tally & { status: Status }> {
  const subject: { status: Status; places: Place[] } = await ctx.runQuery(
    internal.accountDeletion.reportSubject,
    { userId, email },
  );
  const rows: Record<string, number> = {};
  let total = 0;
  for (const place of [null, ...subject.places]) {
    for (const { id, store } of sourcesFor(place)) {
      let cursor: string | null = null;
      let count = 0;
      for (;;) {
        const page: { count: number; cursor: string; isDone: boolean } = await ctx.runQuery(
          internal.accountDeletion.countPage,
          { userId, email, place, source: id, cursor },
        );
        count += page.count;
        cursor = page.cursor;
        if (page.isDone) break;
      }
      rows[store] = (rows[store] ?? 0) + count;
      total += count;
    }
  }
  return { status: subject.status, rows, total };
}

export const accountDeletionReport = internalAction({
  args: { userId: v.string(), email: v.optional(v.string()) },
  handler: async (ctx, { userId, email }): Promise<Tally & { status: Status }> =>
    await tally(ctx, userId, email === undefined ? undefined : requireEmail(email)),
});

export async function findConfirmedUser(
  ctx: ActionCtx,
  args: { email: string; confirmEmail?: string },
) {
  const email = requireEmail(args.email);
  if (args.confirmEmail !== undefined && normaliseEmail(args.confirmEmail) !== email) {
    throw appError("VALIDATION", "confirmEmail must be the account's email");
  }
  const user = await findUserByEmail(ctx, email);
  if (user === null) throw appError("NOT_FOUND", "Account not found");
  return user;
}

export const deleteAccount = internalAction({
  args: {
    email: v.string(),
    confirmEmail: v.optional(v.string()),
    operatorEmail: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Tally & { userId: string; dryRun: boolean }> => {
    const user = await findConfirmedUser(ctx, args);
    const userId = user._id;
    await ctx.runQuery(internal.accountDeletion.checkRequest, { userId });
    const { rows, total } = await tally(ctx, userId, normaliseEmail(args.email));
    const dryRun = args.confirmEmail === undefined;
    if (!dryRun) {
      await ctx.runMutation(internal.accountDeletion.begin, {
        userId,
        operatorEmail: args.operatorEmail,
      });
    }
    return { userId, dryRun, rows, total };
  },
});
