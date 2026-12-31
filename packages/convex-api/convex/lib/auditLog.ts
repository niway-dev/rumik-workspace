import type { GenericDatabaseWriter } from "convex/server";
import type { AuditAction, AuditActor, AuditOutcome, AuditTarget } from "@rumik/domain/audit";
import type { DataModel, Doc } from "../_generated/dataModel";
import type { Access } from "./guard";
import { hashToken } from "./tokens";

export type AuditMetadata = NonNullable<Doc<"auditEvents">["metadata"]>;

export type AuditEventInput = {
  workspaceId?: string;
  action: AuditAction;
  actor: AuditActor;
  onBehalfOf?: AuditActor;
  target?: AuditTarget;
  outcome: AuditOutcome;
  metadata?: AuditMetadata;
};

function compactMetadata(metadata: AuditMetadata | undefined): AuditMetadata | undefined {
  if (metadata === undefined) return undefined;
  const entries = Object.entries(metadata).filter(([, value]) => value !== undefined);
  return entries.length === 0 ? undefined : (Object.fromEntries(entries) as AuditMetadata);
}

/** One `auditEvents` row; callers pass the raw or `ctx.sys.db` writer of the same transaction. */
export async function writeAuditEvent(
  db: GenericDatabaseWriter<DataModel>,
  event: AuditEventInput,
): Promise<void> {
  const metadata = compactMetadata(event.metadata);
  await db.insert("auditEvents", {
    ...(event.workspaceId === undefined ? {} : { workspaceId: event.workspaceId }),
    at: Date.now(),
    action: event.action,
    actor: event.actor,
    ...(event.onBehalfOf === undefined ? {} : { onBehalfOf: event.onBehalfOf }),
    ...(event.target === undefined ? {} : { target: event.target }),
    outcome: event.outcome,
    ...(metadata === undefined ? {} : { metadata }),
  });
}

export async function operatorAuditActor(email: string | undefined): Promise<AuditActor> {
  const normalized = email?.trim().toLowerCase();
  if (normalized === undefined || normalized === "") return { kind: "operator", id: "unknown" };
  return { kind: "operator", id: await hashToken(normalized) };
}

export function auditActorOf(access: Access): { actor: AuditActor; onBehalfOf?: AuditActor } {
  const actor: AuditActor =
    access.actor.kind === "member"
      ? { kind: "member", id: access.actor.id }
      : access.actor.kind === "agent"
        ? { kind: "agent", id: access.actor.id }
        : { kind: "system", id: access.actor.id };
  const onBehalfOf =
    access.onBehalfOf === undefined
      ? undefined
      : ({ kind: "member", id: access.onBehalfOf.id } satisfies AuditActor);
  return onBehalfOf === undefined ? { actor } : { actor, onBehalfOf };
}
