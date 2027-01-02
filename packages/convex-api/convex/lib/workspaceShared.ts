import type { Doc } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";
import type { RATE_LIMIT_CONFIGS } from "./rateLimits";

// See docs/features/data-export-and-deletion.md.

type BucketOwner = "workspace" | "workspacePrefix" | "deletedWithItsRow" | "notOfAWorkspace";

const BUCKET_OWNERS: Record<keyof typeof RATE_LIMIT_CONFIGS, BucketOwner> = {
  invitationCreates: "workspace",
  testEmailSends: "workspace",
  bodySaves: "workspacePrefix",
  commentCreates: "workspacePrefix",
  attachmentUploads: "deletedWithItsRow",
  agentKeyWrites: "deletedWithItsRow",
  agentKeyWritesSoftCap: "deletedWithItsRow",
  githubRepoRefresh: "deletedWithItsRow",
  invitationCreatesByUser: "notOfAWorkspace",
  invitationMailsByRecipient: "notOfAWorkspace",
  workspaceCreates: "notOfAWorkspace",
  authSignUp: "notOfAWorkspace",
  authVerificationEmail: "notOfAWorkspace",
  authPasswordReset: "notOfAWorkspace",
  authSignInEmail: "notOfAWorkspace",
  authTwoFactor: "notOfAWorkspace",
  authTwoFactorPassword: "notOfAWorkspace",
  authTwoFactorAccount: "notOfAWorkspace",
  authResetMail: "notOfAWorkspace",
  authVerificationMail: "notOfAWorkspace",
  authResetMailCeiling: "notOfAWorkspace",
  authVerificationMailCeiling: "notOfAWorkspace",
  authCallbackFailures: "notOfAWorkspace",
  opsCalls: "notOfAWorkspace",
  opsAuthFailures: "notOfAWorkspace",
  adminKitJoin: "notOfAWorkspace",
  adminKitStatus: "notOfAWorkspace",
  adminKitAuthFailures: "notOfAWorkspace",
};

export function workspaceBuckets(db: DatabaseReader, workspaceId: string) {
  return Object.entries(BUCKET_OWNERS)
    .filter(([, owner]) => owner === "workspace" || owner === "workspacePrefix")
    .map(([name, owner]) =>
      db
        .query("rateLimits")
        .withIndex("name", (q) =>
          owner === "workspace"
            ? q.eq("name", name).eq("key", workspaceId)
            : q.eq("name", name).gte("key", `${workspaceId}:`).lt("key", `${workspaceId};`),
        ),
    );
}

export async function countWorkspaceBuckets(
  db: DatabaseReader,
  workspaceId: string,
): Promise<number> {
  let count = 0;
  for (const bucket of workspaceBuckets(db, workspaceId)) count += (await bucket.collect()).length;
  return count;
}

/** The tokens of an installation that no other workspace still uses. */
export async function exclusiveTokens(
  db: DatabaseReader,
  workspaceId: string,
  installationId: string,
): Promise<Doc<"githubInstallationTokens">[]> {
  const users = await db
    .query("githubInstallations")
    .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
    .collect();
  const held = users.some((user) => user.workspaceId === workspaceId);
  const usedElsewhere = users.some(
    (user) => user.workspaceId !== workspaceId && user.status !== "removed",
  );
  if (!held || usedElsewhere) return [];
  return await db
    .query("githubInstallationTokens")
    .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
    .collect();
}

export async function countExclusiveTokens(
  db: DatabaseReader,
  workspaceId: string,
): Promise<number> {
  const installations = await db
    .query("githubInstallations")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .collect();
  let count = 0;
  for (const installationId of new Set(installations.map((row) => row.installationId))) {
    count += (await exclusiveTokens(db, workspaceId, installationId)).length;
  }
  return count;
}
