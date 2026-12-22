/**
 * Public Convex functions that do not use the guard. Each maps `module:export` to a one-line reason.
 * The reason must not be blank, and an entry must name a public function that is not
 * `"workspace"`-guarded: `tests/guardCoverage.test.ts` fails on a blank reason and on a stale key
 * (renamed, deleted, internal, or migrated to the guard).
 */
export const PUBLIC_ALLOWLIST: Record<string, string> = {
  "auth:getCurrentUser": "returns the caller's own auth user; no workspace data",
  "auth:getAuthProviders":
    "tells the login/signup screen whether Google OAuth is enabled and whether sign-up is invite-only on this deployment; returns only two booleans, no secrets, allowlist entries or PII",
  "invitations:previewInvitation":
    "called by a user who is not yet a member, so it cannot use the workspace guard; the token holder sees the workspace name, the role, the inviter's display name, an email hint, an expired flag and the live invited teamNames in this workspace, never the full email or any id",
  "invitations:acceptInvitation":
    "creates the membership, so no member row exists yet; identity binds to the invited email",
  "attachments:finalize":
    "an action with no database: it checks the verified identity, and its first step, the guarded internal query `attachments:checkUpload`, resolves membership and write access before any file is read",
  "workspaces:createWorkspace":
    "identity-only: creates a workspace the caller does not belong to yet",
  "workspaces:listMyWorkspaces":
    "identity-only: lists the caller's own memberships across workspaces",
};
