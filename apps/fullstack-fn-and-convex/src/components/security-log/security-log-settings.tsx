import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import type { AuditAction, AuditActor, AuditOutcome, AuditTarget } from "@rumik/domain/audit";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { AuditEventView } from "@rumik/convex-api/convex/model/auditLog";
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rumik/web-ui";
import { useEffect, useState } from "react";

import { Muted, Section } from "@/components/page";

type PageData = {
  page: AuditEventView[];
  isDone: boolean;
  continueCursor: string;
};

const ACTION_LABELS: Record<AuditAction, string> = {
  "member.role_changed": "Member role changed",
  "member.suspended": "Member suspended",
  "member.reactivated": "Member reactivated",
  "member.removed": "Member removed",
  "invitation.created": "Invitation created",
  "invitation.revoked": "Invitation revoked",
  "invitation.accepted": "Invitation accepted",
  "team.created": "Team created",
  "team.member_added": "Team member added",
  "team.member_removed": "Team member removed",
  "team.member_role_changed": "Team member role changed",
  "join_request.approved": "Join request approved",
  "join_request.declined": "Join request declined",
  "agent.created": "Agent created",
  "agent.archived": "Agent archived",
  "agent.key_minted": "Agent key minted",
  "agent.key_revoked": "Agent key revoked",
  "doc_grant.shared": "Document shared",
  "doc_grant.revoked": "Document share revoked",
  "github.installation_connected": "GitHub installation connected",
  "github.installation_disconnected": "GitHub installation disconnected",
  "github.repo_linked": "Repository linked",
  "github.repo_unlinked": "Repository unlinked",
  "github.rule_created": "GitHub rule created",
  "github.rule_updated": "GitHub rule updated",
  "github.rule_archived": "GitHub rule archived",
  "workspace.created": "Workspace created",
  "workspace.settings_updated": "Workspace settings updated",
  "workspace.exported": "Workspace exported",
  "workspace.deletion_requested": "Workspace deletion requested",
  "workspace.deletion_cancelled": "Workspace deletion cancelled",
  "workspace.purged": "Workspace deleted",
  "operator.allowlist_approved": "Allowlist emails approved",
  "operator.allowlist_revoked": "Allowlist email revoked",
  "operator.allowlist_status_read": "Allowlist status read",
  "operator.quota_overridden": "Workspace quota overridden",
  "account.signed_in": "Signed in",
  "account.sign_in_failed": "Sign-in failed",
  "account.password_reset_requested": "Password reset requested",
  "account.password_reset_completed": "Password reset completed",
  "account.email_verified": "Email verified",
  "account.two_factor_enabled": "Two-step sign-in turned on",
  "account.two_factor_disabled": "Two-step sign-in turned off",
  "account.two_factor_failed": "Two-step sign-in code refused",
  "account.recovery_codes_regenerated": "Recovery codes replaced",
  "account.recovery_code_used": "Recovery code used",
  "account.exported": "Account exported",
  "account.deletion_requested": "Account deletion requested",
  "account.deleted": "Account deleted",
  "imported_people.exported": "Imported person's data exported",
  "imported_people.erased": "Imported person's data erased",
};

const TARGET_KIND_LABELS: Record<AuditTarget["kind"], string> = {
  member: "Member",
  invitation: "Invitation",
  team: "Team",
  join_request: "Join request",
  agent: "Agent",
  agent_key: "Agent key",
  doc: "Document",
  doc_grant: "Document share",
  github_installation: "GitHub installation",
  repo_link: "Repository",
  rule: "GitHub rule",
  workspace: "Workspace",
  account: "Account",
  allowlist: "Allowlist",
};

const OUTCOME_LABELS: Record<AuditOutcome, string> = {
  success: "Success",
  failure: "Failed",
  denied: "Denied",
};

const ACTOR_KIND_LABELS: Record<AuditActor["kind"], string> = {
  member: "Member",
  agent: "Agent",
  user: "User",
  operator: "Operator",
  system: "System",
};

function whoText(event: AuditEventView): string {
  const actor = event.actorName || ACTOR_KIND_LABELS[event.actor.kind];
  const who = event.actor.kind === "agent" ? `${actor} (agent)` : actor;
  return event.onBehalfOfName === undefined ? who : `${who} for ${event.onBehalfOfName}`;
}

function targetText(target: AuditTarget | undefined, name: string | null | undefined): string {
  if (target === undefined) return "—";
  const kind = TARGET_KIND_LABELS[target.kind];
  return name === null || name === undefined ? kind : `${kind}: ${name}`;
}

function formatTime(at: number): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(at),
  );
}

export function SecurityLogSettings({
  workspaceId,
  isAdmin,
}: {
  workspaceId: string;
  isAdmin: boolean;
}) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [pages, setPages] = useState<Array<{ cursor: string | null; data: PageData }>>([]);
  const query = useQuery({
    ...convexQuery(api.auditLog.listAuditEvents, isAdmin ? { workspaceId, cursor } : "skip"),
    enabled: isAdmin,
  });

  useEffect(() => {
    if (!isAdmin || query.data === undefined) return;
    setPages((previous) => {
      const index = previous.findIndex((entry) => entry.cursor === cursor);
      if (index !== -1 && previous[index]!.data === query.data) return previous;
      const next = [...previous];
      const entry = { cursor, data: query.data };
      if (index === -1) next.push(entry);
      else next[index] = entry;
      return next;
    });
  }, [cursor, isAdmin, query.data]);

  if (!isAdmin) {
    return <Muted>Only workspace owners and admins can view the security log.</Muted>;
  }
  if (pages.length === 0 && query.isPending) {
    return <Muted>Loading security log…</Muted>;
  }
  if (pages.length === 0 && query.isError) {
    return <Muted>Security log could not be loaded right now. Try again in a moment.</Muted>;
  }

  const events = pages.flatMap((entry) => entry.data.page);
  const last = pages[pages.length - 1];
  const hasMore = last !== undefined && !last.data.isDone;
  const loadMore = () => {
    if (last === undefined) return;
    const nextCursor = last.data.continueCursor;
    if (cursor === nextCursor) void query.refetch();
    else setCursor(nextCursor);
  };

  return (
    <Section title="Security log">
      <Muted>
        Who changed access in this workspace, newest first. Deleted users show as Deleted user.
      </Muted>
      {events.length === 0 ? (
        <Muted>No security events yet.</Muted>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Time</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>What</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Outcome</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((event, index) => (
              <TableRow key={`${event.at}-${event.action}-${index}`}>
                <TableCell>{formatTime(event.at)}</TableCell>
                <TableCell>{whoText(event)}</TableCell>
                <TableCell>{ACTION_LABELS[event.action]}</TableCell>
                <TableCell>{targetText(event.target, event.targetName)}</TableCell>
                <TableCell>{OUTCOME_LABELS[event.outcome]}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {query.isError && pages.length > 0 ? (
        <Muted>More events could not be loaded right now. Try again in a moment.</Muted>
      ) : null}
      {hasMore ? (
        <div>
          <Button variant="outline" size="sm" disabled={query.isFetching} onClick={loadMore}>
            {query.isFetching ? "Loading…" : "Load more"}
          </Button>
        </div>
      ) : null}
    </Section>
  );
}
