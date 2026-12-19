import { defineRateLimits } from "convex-helpers/server/rateLimit";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Named limits for `convex-helpers/server/rateLimit`; the `rateLimits` table is `serverOnly`.
 * `agentKeyWrites`: one token bucket per agent key (pass the key's logical id as `key`), 60 writes
 * a minute with a capacity of 60. Reads are not limited.
 * `agentKeyWritesSoftCap`: a separate bucket per key (its own row, full when a workspace first reaches the soft cap), 10 a minute for a workspace at its
 * usage soft cap (`lib/usagePolicy.ts`); used only while the deployment enforces degradation.
 * `invitationCreates`: one token bucket per workspace (pass the workspace id as `key`), a burst of 20
 * invitations that refills 30 an hour, so a compromised admin cannot use the deployment's outbound
 * email quota as a spam relay.
 * `workspaceCreates`: per user (`identity.tokenIdentifier`), burst 5, refills 5/hour.
 * `bodySaves`: per actor in a workspace (`${workspaceId}:${actor.id}`), burst 60, refills 60/min.
 * `commentCreates`: per actor in a workspace (`${workspaceId}:${actor.id}`), burst 20, refills 30/min.
 * `testEmailSends`: per workspace (`workspaceId`), burst 3, refills 5/hour, protecting outbound email.
 * `githubRepoRefresh`: one token bucket per GitHub installation (pass its logical id as `key`), a burst
 * of 5 repository re-reads that refills 10 an hour; each one is a call against the App's GitHub quota.
 * `attachmentUploads`: one token bucket per member (pass the member id as `key`), a burst of 30
 * upload URLs that refills 120 an hour, so a member pasting a batch of screenshots is not stopped
 * and a script cannot fill file storage.
 */
export const { checkRateLimit, rateLimit, resetRateLimit } = defineRateLimits({
  agentKeyWrites: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  agentKeyWritesSoftCap: { kind: "token bucket", rate: 10, period: MINUTE, capacity: 10 },
  invitationCreates: { kind: "token bucket", rate: 30, period: HOUR, capacity: 20 },
  workspaceCreates: { kind: "token bucket", rate: 5, period: HOUR, capacity: 5 },
  bodySaves: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  commentCreates: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 20 },
  testEmailSends: { kind: "token bucket", rate: 5, period: HOUR, capacity: 3 },
  githubRepoRefresh: { kind: "token bucket", rate: 10, period: HOUR, capacity: 5 },
  attachmentUploads: { kind: "token bucket", rate: 120, period: HOUR, capacity: 30 },
});
