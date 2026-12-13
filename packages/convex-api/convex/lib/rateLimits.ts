import { defineRateLimits } from "convex-helpers/server/rateLimit";

const MINUTE = 60_000;

/**
 * Named limits for `convex-helpers/server/rateLimit`; the `rateLimits` table is `serverOnly`.
 * `agentKeyWrites`: one token bucket per agent key (pass the key's logical id as `key`), 60 writes
 * a minute with a capacity of 60. Reads are not limited.
 */
export const { checkRateLimit, rateLimit, resetRateLimit } = defineRateLimits({
  agentKeyWrites: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
});
