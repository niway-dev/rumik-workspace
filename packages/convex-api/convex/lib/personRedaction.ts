// See docs/features/data-export-and-deletion.md.

import type { DatabaseReader } from "../_generated/server";

export const DELETED_PERSON_NAME = "Deleted user";
export const DELETED_AGENT_NAME = "Deleted agent";
export const deletedUserId = (memberId: string) => `deleted:${memberId}`;

export type Redaction = {
  memberId: string;
  agentNames: ReadonlySet<string>;
  identityIds: ReadonlySet<string>;
};

type Fields = Record<string, unknown>;

const stopPreview = (agentName: string) => `Stopped ${agentName}'s lease`;

function redact(value: unknown, who: Redaction): unknown {
  if (Array.isArray(value)) return value.map((entry) => redact(entry, who));
  if (typeof value !== "object" || value === null) return value;
  const fields: Fields = Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, redact(entry, who)]),
  );
  const { actorMemberId, actorAgentName, onBehalfOfMemberId, agentName, preview } = fields;
  if (
    typeof actorAgentName === "string" &&
    (actorMemberId === who.memberId ||
      (actorMemberId === undefined && who.agentNames.has(actorAgentName)))
  ) {
    fields.actorAgentName = DELETED_AGENT_NAME;
  }
  if (fields.id === who.memberId && typeof fields.name === "string") {
    fields.name = DELETED_PERSON_NAME;
  }
  if (typeof agentName === "string" && onBehalfOfMemberId === who.memberId) {
    fields.agentName = DELETED_AGENT_NAME;
  }
  if (typeof preview === "string") {
    const stopped = [...who.agentNames].some((name) => preview === stopPreview(name));
    if (stopped) fields.preview = stopPreview(DELETED_AGENT_NAME);
  }
  return fields;
}

function changedFields(before: Fields, after: Fields): Fields {
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key]),
    ),
  );
}

export function redactedNotification(row: Fields, who: Redaction): Fields | null {
  const changed = changedFields(row, redact(row, who) as Fields);
  return Object.keys(changed).length === 0 ? null : changed;
}

function redactedMember(patch: Fields, memberId: string): Fields {
  const next = { ...patch };
  if ("displayName" in next) next.displayName = DELETED_PERSON_NAME;
  if ("username" in next) next.username = null;
  if ("email" in next) next.email = "";
  if ("userId" in next) next.userId = deletedUserId(memberId);
  return next;
}

function redactedIdentity(patch: Fields): Fields {
  const next = { ...patch };
  if ("login" in next) next.login = "";
  if ("externalUserId" in next) next.externalUserId = "";
  return next;
}

function isTheirIdentity(entityId: string, patch: Fields, who: Redaction): boolean {
  return who.identityIds.has(entityId) || patch.memberId === who.memberId;
}

export function redactedPatch(
  op: { entityKind: string; entityId: string; patch: unknown },
  who: Redaction,
): Fields | null {
  const patch = (op.patch ?? {}) as Fields;
  let next: Fields;
  if (op.entityKind === "member" && op.entityId === who.memberId) {
    next = redactedMember(patch, who.memberId);
  } else if (op.entityKind === "externalIdentity" && isTheirIdentity(op.entityId, patch, who)) {
    next = redactedIdentity(patch);
  } else {
    next = redact(patch, who) as Fields;
  }
  return JSON.stringify(next) === JSON.stringify(patch) ? null : next;
}

// Keep this refusal: docs/features/data-export-and-deletion.md
export async function erasureOverlaps(db: DatabaseReader, workspaceId: string, since: number) {
  const running = await db
    .query("accountDeletions")
    .withIndex("by_completed", (q) => q.eq("completedAt", undefined))
    .collect();
  const finished = await db
    .query("accountDeletions")
    .withIndex("by_completed", (q) => q.gte("completedAt", since))
    .collect();
  return [...running, ...finished].some((deletion) =>
    deletion.workspaces.some((place) => place.workspaceId === workspaceId),
  );
}
