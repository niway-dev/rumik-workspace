import { defineRateLimits, type RateLimitConfig } from "convex-helpers/server/rateLimit";
import { hashToken } from "./tokens";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The shortest time the daily prune keeps a bucket. */
export const AUTH_BUCKET_RETENTION_MS = HOUR;

export const AUTH_MAIL_KINDS = ["authResetMail", "authVerificationMail"] as const;
export type AuthMailKind = (typeof AUTH_MAIL_KINDS)[number];

export const AUTH_MAIL_BUCKET_NAMES = [
  ...AUTH_MAIL_KINDS,
  "authResetMailCeiling",
  "authVerificationMailCeiling",
] as const;

/** The buckets of the unauthenticated auth routes. */
export const AUTH_RATE_LIMIT_NAMES = [
  "authSignUp",
  "authVerificationEmail",
  "authPasswordReset",
  "authSignInEmail",
  "authTwoFactor",
  "authTwoFactorPassword",
] as const;

/** The only names the daily prune deletes. */
export const PRUNED_BUCKET_NAMES = [
  ...AUTH_RATE_LIMIT_NAMES,
  "authTwoFactorAccount",
  ...AUTH_MAIL_BUCKET_NAMES,
  "authCallbackFailures",
  "opsAuthFailures",
  "adminKitJoin",
  "adminKitStatus",
  "adminKitAuthFailures",
  "invitationCreatesByUser",
  "invitationMailsByRecipient",
] as const;

/**
 * Named limits for `convex-helpers/server/rateLimit`; the `rateLimits` table is `serverOnly`.
 * `agentKeyWrites`: one token bucket per agent key (pass the key's logical id as `key`), 60 writes
 * a minute with a capacity of 60. Reads are not limited.
 * `agentKeyWritesSoftCap`: a separate bucket per key (its own row, full when a workspace first reaches the soft cap), 10 a minute for a workspace at its
 * usage soft cap (`lib/usagePolicy.ts`); used only while the deployment enforces degradation.
 * `invitationCreates`: one token bucket per workspace (pass the workspace id as `key`), a burst of 20
 * invitations that refills 30 an hour, so a compromised admin cannot use the deployment's outbound
 * email quota as a spam relay.
 * `invitationCreatesByUser` and `invitationMailsByRecipient`: see docs/features/auth.md.
 * `workspaceCreates`: per user (`identity.tokenIdentifier`), burst 5, refills 5/hour.
 * `bodySaves`: per actor in a workspace (`${workspaceId}:${actor.id}`), burst 60, refills 60/min.
 * `commentCreates`: per actor in a workspace (`${workspaceId}:${actor.id}`), burst 20, refills 30/min.
 * `testEmailSends`: per workspace (`workspaceId`), burst 3, refills 5/hour, protecting outbound email.
 * `githubRepoRefresh`: one token bucket per GitHub installation (pass its logical id as `key`), a burst
 * of 5 repository re-reads that refills 10 an hour; each one is a call against the App's GitHub quota.
 * `attachmentUploads`: one token bucket per member (pass the member id as `key`), a burst of 30
 * upload URLs that refills 120 an hour, so a member pasting a batch of screenshots is not stopped
 * and a script cannot fill file storage.
 * `authSignUp`, `authVerificationEmail`, `authPasswordReset`, `authSignInEmail`, `authTwoFactor` and
 * `authTwoFactorPassword`: one bucket per client address (pass the SHA-256 of the address as `key`)
 * for the Better Auth routes on `*.convex.site/api/auth/*` (`lib/authRateLimit.ts`).
 * Sign-up: burst 30, refills 5 per 10 minutes. The two email-sending routes: burst 10, refills 3 per
 * 10 minutes. Email sign-in: burst 30, refills 10 per 5 minutes. The bursts let people who share one
 * address in together (docs/features/auth.md). The two second-step code routes share 10 per 5 minutes, and the four two-step settings
 * routes that check the password share another 10 per 5 minutes.
 * `authTwoFactorAccount`: one bucket per user (pass the Better Auth user id as `key`) shared by the
 * two-step routes when the caller is signed in, 10 per 5 minutes, whatever the address.
 * The auth mail buckets: docs/features/auth.md.
 * `authCallbackFailures`: one bucket per client address (hashed) for failed OAuth callback audit
 * writes, 5 per 10 minutes.
 * `opsCalls` and `opsAuthFailures`: the operator API call bucket (120 per minute, one key) and
 * failed-authorization bucket per hashed client address (30 per minute); see docs/features/auth.md.
 * `adminKitJoin`, `adminKitStatus` and `adminKitAuthFailures`: the optional operator waitlist, per
 * hashed client address: 5 joins, 30 status reads and 30 failed authorizations per minute.
 */
export const RATE_LIMIT_CONFIGS = {
  agentKeyWrites: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  agentKeyWritesSoftCap: { kind: "token bucket", rate: 10, period: MINUTE, capacity: 10 },
  invitationCreates: { kind: "token bucket", rate: 30, period: HOUR, capacity: 20 },
  invitationCreatesByUser: { kind: "token bucket", rate: 10, period: 24 * HOUR, capacity: 10 },
  invitationMailsByRecipient: { kind: "token bucket", rate: 3, period: 24 * HOUR, capacity: 3 },
  workspaceCreates: { kind: "token bucket", rate: 5, period: HOUR, capacity: 5 },
  bodySaves: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
  commentCreates: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 20 },
  testEmailSends: { kind: "token bucket", rate: 5, period: HOUR, capacity: 3 },
  githubRepoRefresh: { kind: "token bucket", rate: 10, period: HOUR, capacity: 5 },
  attachmentUploads: { kind: "token bucket", rate: 120, period: HOUR, capacity: 30 },
  authSignUp: { kind: "token bucket", rate: 5, period: 10 * MINUTE, capacity: 30 },
  authVerificationEmail: { kind: "token bucket", rate: 3, period: 10 * MINUTE, capacity: 10 },
  authPasswordReset: { kind: "token bucket", rate: 3, period: 10 * MINUTE, capacity: 10 },
  authSignInEmail: { kind: "token bucket", rate: 10, period: 5 * MINUTE, capacity: 30 },
  authTwoFactor: { kind: "token bucket", rate: 10, period: 5 * MINUTE, capacity: 10 },
  authTwoFactorPassword: { kind: "token bucket", rate: 10, period: 5 * MINUTE, capacity: 10 },
  authTwoFactorAccount: { kind: "token bucket", rate: 10, period: 5 * MINUTE, capacity: 10 },
  authResetMail: { kind: "token bucket", rate: 5, period: DAY, capacity: 5 },
  authVerificationMail: { kind: "token bucket", rate: 5, period: DAY, capacity: 5 },
  authResetMailCeiling: { kind: "token bucket", rate: 20, period: DAY, capacity: 20 },
  authVerificationMailCeiling: { kind: "token bucket", rate: 20, period: DAY, capacity: 20 },
  authCallbackFailures: { kind: "token bucket", rate: 5, period: 10 * MINUTE, capacity: 5 },
  opsCalls: { kind: "token bucket", rate: 120, period: MINUTE, capacity: 120 },
  opsAuthFailures: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 30 },
  adminKitJoin: { kind: "token bucket", rate: 5, period: MINUTE, capacity: 5 },
  adminKitStatus: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 30 },
  adminKitAuthFailures: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 30 },
} as const satisfies Record<string, RateLimitConfig>;

export const { checkRateLimit, rateLimit, resetRateLimit } = defineRateLimits(RATE_LIMIT_CONFIGS);

export function bucketRetentionMs(name: (typeof PRUNED_BUCKET_NAMES)[number]): number {
  const { rate, period, capacity } = RATE_LIMIT_CONFIGS[name];
  return Math.max(AUTH_BUCKET_RETENTION_MS, (capacity / rate) * period);
}

export const recipientKey = (email: string) => hashToken(email.trim().toLowerCase());

export const actorBucketKey = (workspaceId: string, actorId: string) => `${workspaceId}:${actorId}`;
