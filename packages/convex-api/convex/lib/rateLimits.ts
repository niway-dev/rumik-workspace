import { defineRateLimits } from "convex-helpers/server/rateLimit";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Named limits for `convex-helpers/server/rateLimit`; the `rateLimits` table is `serverOnly`.
 * `agentKeyWrites`: one token bucket per agent key (pass the key's logical id as `key`), 60 writes
 * a minute with a capacity of 60. Reads are not limited.
 * `invitationCreates`: one token bucket per workspace (pass the workspace id as `key`), a burst of 20
 * invitations that refills 30 an hour, so a compromised admin cannot use the deployment's outbound
 * email quota as a spam relay.
 * `githubRepoRefresh`: one token bucket per GitHub installation (pass its logical id as `key`), a burst
 * of 5 repository re-reads that refills 10 an hour; each one is a call against the App's GitHub quota.
 */
export const { checkRateLimit, rateLimit, resetRateLimit } = defineRateLimits({
  agentKeyWrites: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  invitationCreates: { kind: "token bucket", rate: 30, period: HOUR, capacity: 20 },
  githubRepoRefresh: { kind: "token bucket", rate: 10, period: HOUR, capacity: 5 },
});
