export const AUDIT_ACTIONS = [
  "member.role_changed",
  "member.suspended",
  "member.reactivated",
  "member.removed",
  "invitation.created",
  "invitation.revoked",
  "invitation.accepted",
  "team.created",
  "team.member_added",
  "team.member_removed",
  "team.member_role_changed",
  "join_request.approved",
  "join_request.declined",
  "agent.created",
  "agent.archived",
  "agent.key_minted",
  "agent.key_revoked",
  "doc_grant.shared",
  "doc_grant.revoked",
  "github.installation_connected",
  "github.installation_disconnected",
  "github.repo_linked",
  "github.repo_unlinked",
  "github.rule_created",
  "github.rule_updated",
  "github.rule_archived",
  "workspace.created",
  "workspace.settings_updated",
  "workspace.exported",
  "workspace.deletion_requested",
  "workspace.deletion_cancelled",
  "workspace.purged",
  "operator.allowlist_approved",
  "operator.allowlist_revoked",
  "operator.allowlist_status_read",
  "operator.quota_overridden",
  "account.signed_in",
  "account.sign_in_failed",
  "account.password_reset_requested",
  "account.password_reset_completed",
  "account.email_verified",
  "account.two_factor_enabled",
  "account.two_factor_disabled",
  "account.two_factor_failed",
  "account.recovery_codes_regenerated",
  "account.recovery_code_used",
  "account.exported",
  "account.deletion_requested",
  "account.deleted",
  "imported_people.exported",
  "imported_people.erased",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ACTOR_KINDS = ["member", "agent", "user", "operator", "system"] as const;
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];
export type AuditActor = { kind: AuditActorKind; id: string };

export const AUDIT_OUTCOMES = ["success", "failure", "denied"] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const AUDIT_TARGET_KINDS = [
  "member",
  "invitation",
  "team",
  "join_request",
  "agent",
  "agent_key",
  "doc",
  "doc_grant",
  "github_installation",
  "repo_link",
  "rule",
  "workspace",
  "account",
  "allowlist",
] as const;
export type AuditTargetKind = (typeof AUDIT_TARGET_KINDS)[number];
export type AuditTarget = { kind: AuditTargetKind; id: string };

export const AUDIT_RETENTION_DAYS = 400;
export const AUDIT_RETENTION_MS = AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
