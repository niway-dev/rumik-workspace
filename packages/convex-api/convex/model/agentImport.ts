import { PEOPLE_NOTICE_VERSION, PEOPLE_RETENTION_DAYS } from "@rumik/domain/people";
import { newLogicalId, parseScopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import {
  deletePersonIfUnlinked,
  findPerson,
  firstImportedIssue,
  isExpired,
  withoutEmails,
} from "../lib/importedPeople";
import { canWrite } from "../lib/policy";
import { requireKeyScope } from "./access";
import { requireTeamByKey } from "./agentTracker";
import { applyIssueUpdate, operationMeta, validateAssignee } from "./issues";
import { requireLogicalId, type ReadCtx, type WriteCtx } from "./shared";

// `import.record`, `import.people`, `import.assign` and `import.forget`. The route arguments arrive
// unchecked (`v.any()`), and no message here repeats a value. See docs/features/linear-importer.md.

export const MAX_RECORD_ISSUES = 50;
const ASSIGN_BATCH = 50;
const FORGET_BATCH = 500;
const MAX_NAME_LENGTH = 200;
const MAX_EMAIL_LENGTH = 254;
const MAX_URL_LENGTH = 2048;
const DAY_MS = 24 * 60 * 60 * 1000;
/** An id or identifier of the source tool; it cannot hold an email address. */
const SOURCE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const EMAIL = /^[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+$/;

type Source = Doc<"importedPeople">["source"];
type OriginInput = {
  issueId: string;
  externalId: string;
  identifier: string;
  url: string;
  originalCreatedAt: number;
  personExternalId?: string;
};
type PersonInput = { externalId: string; name: string; email: string };

const invalid = (field: string, message = `${field} is not valid`) =>
  appError("VALIDATION", message, { field });

function requireFields(
  value: unknown,
  field: string,
  names: readonly string[],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(field);
  if (Object.keys(value).some((name) => !names.includes(name))) {
    throw invalid(field, `${field} takes only ${names.join(", ")}`);
  }
  return value as Record<string, unknown>;
}

function requireText(value: unknown, field: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) throw invalid(field);
  return value;
}

function requireList(value: unknown, field: string, min: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > MAX_RECORD_ISSUES) {
    throw invalid(field, `${field} must hold ${min} to ${MAX_RECORD_ISSUES} items`);
  }
  return value;
}

function requireUnique(values: string[], field: string): void {
  if (new Set(values).size !== values.length) {
    throw invalid(field, `${field} holds the same id twice`);
  }
}

function parseOrigin(value: unknown, index: number): OriginInput {
  const at = `issues[${index}]`;
  const row = requireFields(value, at, [
    "issueId",
    "externalId",
    "identifier",
    "url",
    "originalCreatedAt",
    "personExternalId",
  ]);
  if (typeof row.issueId !== "string") throw invalid(`${at}.issueId`);
  requireLogicalId(row.issueId, `${at}.issueId`);
  const url = requireText(row.url, `${at}.url`, /^https:\/\/[^\s@]+$/);
  if (url.length > MAX_URL_LENGTH) throw invalid(`${at}.url`);
  const created = row.originalCreatedAt;
  if (typeof created !== "number" || !Number.isInteger(created) || created < 0) {
    throw invalid(`${at}.originalCreatedAt`);
  }
  return {
    issueId: row.issueId,
    externalId: requireText(row.externalId, `${at}.externalId`, SOURCE_ID),
    identifier: requireText(row.identifier, `${at}.identifier`, SOURCE_ID),
    url,
    originalCreatedAt: created,
    ...(row.personExternalId === undefined
      ? {}
      : {
          personExternalId: requireText(row.personExternalId, `${at}.personExternalId`, SOURCE_ID),
        }),
  };
}

function parsePerson(value: unknown, index: number): PersonInput {
  const at = `people[${index}]`;
  const row = requireFields(value, at, ["externalId", "name", "email"]);
  const email =
    typeof row.email === "string" ? row.email.trim().toLowerCase() : (row.email as unknown);
  if (typeof email !== "string" || email.length > MAX_EMAIL_LENGTH || !EMAIL.test(email)) {
    throw invalid(`${at}.email`);
  }
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (name === "" || name.length > MAX_NAME_LENGTH) throw invalid(`${at}.name`);
  return {
    externalId: requireText(row.externalId, `${at}.externalId`, SOURCE_ID),
    name: withoutEmails(name, email),
    email,
  };
}

/** The live owner or admin check: a key has no role of its own. */
function requireAdminDelegator(access: Access): void {
  if (access.member.role !== "owner" && access.member.role !== "admin") {
    throw appError("FORBIDDEN", "The person behind the key must be a workspace owner or admin", {
      reason: "role",
    });
  }
}

/**
 * The consent to store people: the `people:import` scope, ticked next to the current notice, on a
 * key of someone who is an owner or admin now. Keep all three: docs/features/linear-importer.md.
 */
function requirePeopleConsent(access: Access): void {
  requireKeyScope(access, "people:import");
  if (access.agentKey?.peopleNoticeVersion !== PEOPLE_NOTICE_VERSION) {
    throw appError(
      "FORBIDDEN",
      "The consent notice changed since this key was minted; mint a new key",
      { reason: "notice" },
    );
  }
  requireAdminDelegator(access);
}

/** A live issue of a team the key writes. */
async function requireCoveredIssue(
  ctx: ReadCtx,
  access: Access,
  issueId: string,
  field: string,
): Promise<Doc<"issues">> {
  const issue = await ctx.db
    .query("issues")
    .withIndex("by_logical_id", (q) => q.eq("id", issueId))
    .first();
  if (
    issue === null ||
    issue.workspaceId !== access.workspaceId ||
    issue.purgingAt !== undefined ||
    parseScopeKey(issue.scopeKey).kind !== "team" ||
    !canWrite(access, issue.scopeKey)
  ) {
    throw appError("NOT_FOUND", "Issue not found", { field });
  }
  return issue;
}

async function upsertPerson(
  ctx: WriteCtx,
  access: Access,
  source: Source,
  person: PersonInput,
  now: number,
): Promise<string> {
  const existing = await ctx.sys.db
    .query("importedPeople")
    .withIndex("by_ws_source_external", (q) =>
      q
        .eq("workspaceId", access.workspaceId)
        .eq("source", source)
        .eq("externalId", person.externalId),
    )
    .first();
  const consent = {
    name: person.name,
    email: person.email,
    noticeVersion: PEOPLE_NOTICE_VERSION,
    actor: access.actor,
    onBehalfOf: access.onBehalfOf!,
  };
  const term = { createdAt: now, expiresAt: now + PEOPLE_RETENTION_DAYS * DAY_MS };
  if (existing !== null) {
    // Keep the first term: a second run must not stretch the 12 months.
    await ctx.sys.db.patch(existing._id, { ...consent, ...(isExpired(existing, now) ? term : {}) });
    return existing.id;
  }
  const id = newLogicalId();
  await ctx.sys.db.insert("importedPeople", {
    workspaceId: access.workspaceId,
    id,
    source,
    externalId: person.externalId,
    ...consent,
    ...term,
  });
  return id;
}

export async function recordImport(
  ctx: WriteCtx,
  access: Access,
  input: {
    teamKey: unknown;
    importSource: unknown;
    issues: unknown;
    people?: unknown;
  },
): Promise<{ recorded: number; people: number }> {
  const hasPeople =
    input.people !== undefined && !(Array.isArray(input.people) && input.people.length === 0);
  // First, so a refused key learns nothing from the rest of the call and stores none of it.
  if (hasPeople) requirePeopleConsent(access);
  if (input.importSource !== "linear")
    throw invalid("importSource", 'importSource must be "linear"');
  const source: Source = input.importSource;
  if (typeof input.teamKey !== "string") throw invalid("teamKey");
  await requireTeamByKey(ctx, access, input.teamKey);

  const origins = requireList(input.issues, "issues", 1).map(parseOrigin);
  const people = hasPeople ? requireList(input.people, "people", 1).map(parsePerson) : [];
  requireUnique(
    origins.map((origin) => origin.issueId),
    "issues",
  );
  requireUnique(
    people.map((person) => person.externalId),
    "people",
  );
  const referenced = new Set(origins.map((origin) => origin.personExternalId));
  const sent = new Set(people.map((person) => person.externalId));
  origins.forEach((origin, index) => {
    if (origin.personExternalId !== undefined && !sent.has(origin.personExternalId)) {
      throw invalid(`issues[${index}].personExternalId`, "personExternalId is not in people");
    }
  });
  people.forEach((person, index) => {
    if (!referenced.has(person.externalId)) {
      throw invalid(`people[${index}]`, "No issue of this call belongs to this person");
    }
  });

  const teamOf = new Map<string, string>();
  for (const [index, origin] of origins.entries()) {
    const field = `issues[${index}].issueId`;
    const issue = await requireCoveredIssue(ctx, access, origin.issueId, field);
    teamOf.set(origin.issueId, issue.teamId);
  }

  const now = Date.now();
  const personIds = new Map<string, string>();
  for (const person of people) {
    personIds.set(person.externalId, await upsertPerson(ctx, access, source, person, now));
  }
  const replaced = new Set<string>();
  for (const { personExternalId, ...origin } of origins) {
    const personId = personExternalId === undefined ? undefined : personIds.get(personExternalId);
    const row = {
      ...origin,
      workspaceId: access.workspaceId,
      teamId: teamOf.get(origin.issueId)!,
      source,
      ...(personId === undefined ? {} : { personId }),
    };
    const existing = await firstImportedIssue(ctx.sys.db, access.workspaceId, origin.issueId);
    if (existing === null) {
      await ctx.sys.db.insert("importedIssues", row);
      continue;
    }
    if (personId !== undefined && existing.personId !== undefined) replaced.add(existing.personId);
    await ctx.sys.db.patch(existing._id, row);
  }
  for (const personId of replaced) {
    await deletePersonIfUnlinked(ctx.sys.db, access.workspaceId, personId);
  }
  return { recorded: origins.length, people: people.length };
}

export type UnmatchedPerson = {
  personId: string;
  name: string;
  issueCount: number;
  /** The active member with the same email. */
  member?: { id: string; displayName: string };
};

async function memberWithEmail(ctx: ReadCtx, access: Access, email: string) {
  const rows = await ctx.db
    .query("members")
    .withIndex("by_email", (q) => q.eq("email", email))
    .collect();
  return rows.find((row) => row.workspaceId === access.workspaceId && row.status === "active");
}

/** The people linked to the team's issues. Never an email. */
export async function listImportedPeople(
  ctx: ReadCtx,
  access: Access,
  input: { teamKey: unknown },
): Promise<{ people: UnmatchedPerson[] }> {
  requireKeyScope(access, "people:import");
  requireAdminDelegator(access);
  if (typeof input.teamKey !== "string") throw invalid("teamKey");
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  const links = await ctx.sys.db
    .query("importedIssues")
    .withIndex("by_ws_team_person", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("teamId", team.id).gt("personId", ""),
    )
    .collect();
  const counts = new Map<string, number>();
  for (const link of links) counts.set(link.personId!, (counts.get(link.personId!) ?? 0) + 1);

  const now = Date.now();
  const people: UnmatchedPerson[] = [];
  for (const [personId, issueCount] of counts) {
    const person = await findPerson(ctx.sys.db, access.workspaceId, personId);
    if (person === null || isExpired(person, now)) continue;
    const member = await memberWithEmail(ctx, access, person.email);
    people.push({
      personId,
      name: withoutEmails(person.name, person.email),
      issueCount,
      ...(member === undefined
        ? {}
        : {
            member: {
              id: member.id,
              displayName: withoutEmails(member.displayName, person.email),
            },
          }),
    });
  }
  people.sort((a, b) => a.name.localeCompare(b.name) || a.personId.localeCompare(b.personId));
  return { people };
}

export type AssignResult = {
  /** Issues that now have the member as assignee. */
  assigned: number;
  /** Issues that already had an assignee, which they keep. */
  kept: number;
  /** Archived issues and issues in the Trash: still linked. */
  skipped: number;
  /** Call again: more issues of this person wait. */
  more: boolean;
};

export async function assignImportedPerson(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; teamKey: unknown; personId: unknown; memberId: unknown },
): Promise<AssignResult> {
  requireKeyScope(access, "people:import");
  requireKeyScope(access, "publish");
  requireAdminDelegator(access);
  if (typeof input.teamKey !== "string") throw invalid("teamKey");
  if (typeof input.personId !== "string") throw invalid("personId");
  if (typeof input.memberId !== "string") throw invalid("memberId");
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  await validateAssignee(ctx, access, team.id, input.memberId);

  const personId = input.personId;
  const result: AssignResult = { assigned: 0, kept: 0, skipped: 0, more: false };
  const person = await findPerson(ctx.sys.db, access.workspaceId, personId);
  // The same answer for an unknown person and one of another team, and for a retry that finds none.
  if (person === null || isExpired(person, Date.now())) return result;
  const links = await ctx.sys.db
    .query("importedIssues")
    .withIndex("by_ws_team_person", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("teamId", team.id).eq("personId", personId),
    )
    .collect();

  for (const link of links) {
    const issue = await ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", link.issueId))
      .first();
    if (
      issue === null ||
      issue.workspaceId !== access.workspaceId ||
      issue.deletedAt !== undefined ||
      issue.archivedAt !== undefined
    ) {
      result.skipped += 1;
      continue;
    }
    if (result.assigned + result.kept >= ASSIGN_BATCH) {
      result.more = true;
      break;
    }
    if (issue.assigneeMemberId === undefined) {
      await applyIssueUpdate(
        ctx,
        access,
        { issueId: issue.id, patch: { assigneeMemberId: input.memberId } },
        operationMeta(access, `${input.operationId}:${issue.id}`),
        { quiet: true },
      );
      result.assigned += 1;
    } else {
      result.kept += 1;
    }
    await ctx.sys.db.patch(link._id, { personId: undefined });
  }
  await deletePersonIfUnlinked(ctx.sys.db, access.workspaceId, personId);
  return result;
}

export type ForgetResult = {
  /** Issues unlinked from a person. */
  issues: number;
  /** People deleted because no issue links to them any more. */
  people: number;
  more: boolean;
};

export async function forgetImportedPeople(
  ctx: WriteCtx,
  access: Access,
  input: { teamKey: unknown; personId?: unknown },
): Promise<ForgetResult> {
  requireKeyScope(access, "publish");
  requireAdminDelegator(access);
  if (typeof input.teamKey !== "string") throw invalid("teamKey");
  if (input.personId !== undefined && typeof input.personId !== "string") throw invalid("personId");
  const personId = input.personId;
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  const links = await ctx.sys.db
    .query("importedIssues")
    .withIndex("by_ws_team_person", (q) => {
      const inTeam = q.eq("workspaceId", access.workspaceId).eq("teamId", team.id);
      return personId === undefined ? inTeam.gt("personId", "") : inTeam.eq("personId", personId);
    })
    .take(FORGET_BATCH + 1);
  const batch = links.slice(0, FORGET_BATCH);
  const unlinked = new Set<string>();
  for (const link of batch) {
    unlinked.add(link.personId!);
    await ctx.sys.db.patch(link._id, { personId: undefined });
  }
  let people = 0;
  for (const id of unlinked) {
    if (await deletePersonIfUnlinked(ctx.sys.db, access.workspaceId, id)) people += 1;
  }
  return { issues: batch.length, people, more: links.length > FORGET_BATCH };
}
