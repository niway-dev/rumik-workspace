import { defineRateLimits } from "convex-helpers/server/rateLimit";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Named limits for `convex-helpers/server/rateLimit`; the `rateLimits` table is `serverOnly`.
 * - `agentKeyWrites`: per agent key (`agentKey.id`), 60 writes/min, capacity 60. Reads are not limited.
 * - `invitationCreates`: per workspace (`workspaceId`), burst 20, refills 30/hour, protecting outbound email.
 * - `workspaceCreates`: per user (`identity.tokenIdentifier`), burst 5, refills 5/hour.
 * - `bodySaves`: per actor in a workspace (`${workspaceId}:${actor.id}`), burst 60, refills 60/min.
 * - `commentCreates`: per actor in a workspace (`${workspaceId}:${actor.id}`), burst 20, refills 30/min.
 * - `testEmailSends`: per workspace (`workspaceId`), burst 3, refills 5/hour, protecting outbound email.
 */
export const { checkRateLimit, rateLimit, resetRateLimit } = defineRateLimits({
  agentKeyWrites: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  invitationCreates: { kind: "token bucket", rate: 30, period: HOUR, capacity: 20 },
  workspaceCreates: { kind: "token bucket", rate: 5, period: HOUR, capacity: 5 },
  bodySaves: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  commentCreates: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 20 },
  testEmailSends: { kind: "token bucket", rate: 5, period: HOUR, capacity: 3 },
});
