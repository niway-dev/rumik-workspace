/**
 * Public Convex functions that do not use the guard. Each maps `module:export` to a one-line reason.
 * The reason must not be blank, and an entry must name a public function that is not
 * `"workspace"`-guarded: `tests/guardCoverage.test.ts` fails on a blank reason and on a stale key
 * (renamed, deleted, internal, or migrated to the guard).
 */
export const PUBLIC_ALLOWLIST: Record<string, string> = {
  "auth:getCurrentUser": "returns the caller's own auth user; no workspace data",
  "workspaces:createWorkspace":
    "identity-only: creates a workspace the caller does not belong to yet",
  "workspaces:listMyWorkspaces":
    "identity-only: lists the caller's own memberships across workspaces",
};
