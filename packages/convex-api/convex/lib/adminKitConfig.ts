// First statement: `convex/tsconfig.json` loads no Node types (the same pattern as `auth.ts`).
declare const process: { env: Record<string, string | undefined> };

import { normalizeAllowlistEmail } from "./signupGate";

/** An unset or shorter secret turns every `/api/admin-kit/*` route off (404). */
export const MIN_ADMIN_KIT_SECRET_LENGTH = 32;

export type AdminKitAccess = { issuer: string; audience: string; operators: readonly string[] };

export type AdminKitConfig = {
  secret: string;
  /** `null` when a setting is missing: no request is then an operator. */
  access: AdminKitAccess | null;
  /** `null` refuses every public join. */
  turnstileSecret: string | null;
  /** `null` when unset: an approval only grants sign-up. */
  approvalWebhook: { url: string; secret: string } | null;
};

const read = (env: Record<string, string | undefined>, name: string) => env[name]?.trim() || null;

/** An https origin, without the trailing slash, which is how the identity proxy writes `iss`. */
function httpsIssuer(raw: string | null): string | null {
  if (raw === null || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  return url.protocol === "https:" && url.origin === raw.replace(/\/$/, "") ? url.origin : null;
}

/**
 * The settings of the optional operator panel API (docs/features/operator-waitlist.md), or `null` when it is
 * off. Read per request: `http.ts` is evaluated at push time, before any variable is known.
 */
export function readAdminKitConfig(
  env: Record<string, string | undefined> = process.env,
): AdminKitConfig | null {
  const secret = read(env, "ADMIN_KIT_SECRET");
  if (secret === null || secret.length < MIN_ADMIN_KIT_SECRET_LENGTH) return null;

  const issuer = httpsIssuer(read(env, "ADMIN_KIT_ACCESS_ISSUER"));
  const audience = read(env, "ADMIN_KIT_ACCESS_AUDIENCE");
  const operators = (read(env, "ADMIN_KIT_OPERATOR_EMAILS") ?? "")
    .split(",")
    .map((email) => normalizeAllowlistEmail(email))
    .filter((email) => email !== null);

  const url = read(env, "ADMIN_KIT_APPROVAL_WEBHOOK_URL");
  const webhookSecret = read(env, "ADMIN_KIT_APPROVAL_WEBHOOK_SECRET");
  return {
    secret,
    access: issuer !== null && audience !== null ? { issuer, audience, operators } : null,
    turnstileSecret: read(env, "ADMIN_KIT_TURNSTILE_SECRET"),
    // A URL with no secret is kept, so the approval fails visibly instead of skipping the call.
    approvalWebhook: url === null ? null : { url, secret: webhookSecret ?? "" },
  };
}
