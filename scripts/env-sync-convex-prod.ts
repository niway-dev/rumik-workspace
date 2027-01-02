/**
 * `bun run env:sync-convex:prod`: syncs Convex production deployment variables from process.env
 * (populated from GitHub Environment `production` secrets and variables in `deploy-production.yml`).
 *
 * Requires `CONVEX_DEPLOY_KEY` so it can never target a local dev deployment. Validates optional
 * Google OAuth and pluggable email provider settings (`cloudflare` | `resend` | `none`) fail-closed
 * before writing anything, pipes every value through stdin (never argv), and prints key names only.
 *
 * The GitHub integration variables are optional (docs/features/env-config.md): the six App
 * credentials are written only as a complete set, and a partial set fails before anything is written.
 * Unset variables are never deleted from the deployment, except the manifest setup flag, which is
 * written as `false`, and `OPS_API_SECRET_PREVIOUS` (docs/features/env-config.md). A failure
 * part-way leaves a partial credential set that fails closed; running the sync again repairs it.
 *
 * Write order matters because `readEmailConfig` throws on a selected provider with a missing
 * credential: a provider's credentials and `MAIL_FROM` are written before `EMAIL_PROVIDER`, and
 * switching to `none` writes `EMAIL_PROVIDER` first, so a mid-sync failure never leaves live
 * production email half-configured. `desired` is a Map whose insertion order is the write order.
 */
import { join } from "node:path";

import {
  MAX_DEPLOYMENT_NAME_LENGTH,
  hasControlCharacters,
  sanitizeLogoUrl,
} from "../packages/domain/src/deployment";
import { spawnRunner, type Runner } from "./infisical";

export const CONVEX_PACKAGE = "packages/convex-api";
const SUPPORTED_EMAIL_PROVIDERS = ["none", "cloudflare", "resend"] as const;
const UNLIMITED = "unlimited";
/** Must match `DEFAULT_TRIAL_LIMITS` and `UNLIMITED` in `packages/convex-api/convex/lib/trialQuotas.ts`. */
const TRIAL_INT_DEFAULTS = [
  ["TRIAL_MAX_WORKSPACES", "1"],
  ["TRIAL_MAX_MEMBERS_PER_WORKSPACE", UNLIMITED],
  ["TRIAL_MAX_TEAMS_PER_WORKSPACE", "2"],
  ["TRIAL_MAX_ISSUES_PER_WORKSPACE", "500"],
  ["TRIAL_MAX_DOCS_PER_WORKSPACE", "50"],
] as const;

/** The GitHub App's six credentials: all or none, never some (`resolveGitHubAppCredentials` fails closed on a partial set). */
export const GITHUB_APP_CREDENTIALS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_SLUG",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
] as const;

/** The R2 file store's four values: all or none (`readR2Config` throws on a partial set). */
export const R2_VARIABLES = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
] as const;
const SUPPORTED_ATTACHMENT_STORES = ["convex", "r2"] as const;
/** Must match `MIN_OPS_SECRET_LENGTH` in `packages/convex-api/convex/lib/opsRoutes.ts`. */
export const MIN_OPS_API_SECRET_LENGTH = 32;
/** The floor of `convex/lib/adminKitConfig.ts`. */
export const MIN_ADMIN_KIT_SECRET_LENGTH = 32;
/** The floor of `packages/convex-api/convex/lib/visitorAddress.ts`. */
export const MIN_AUTH_PROXY_SECRET_LENGTH = 32;

export type ProdSyncOptions = {
  convex: Runner;
  processEnv: Record<string, string | undefined>;
  log: (line: string) => void;
};

type PlanResult =
  | {
      /** Insertion order is the order `syncProd` writes. */
      desired: Map<string, string>;
      requireOnDeployment: string[];
      remove: string[];
      notices: string[];
    }
  | { error: string };

function trimmed(env: Record<string, string | undefined>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

const MIN_AUTH_SECRET_LENGTH = 32;

function parseAuthSecrets(value: string): Map<number, string> | null {
  const versions = new Map<number, string>();
  for (const entry of value.split(",")) {
    const match = /^(\d+):(.*)$/.exec(entry.trim());
    const version = Number(match?.[1]);
    const secret = match?.[2]?.trim() ?? "";
    if (!Number.isSafeInteger(version) || versions.has(version)) return null;
    const [current] = versions;
    if (secret === "" || (current !== undefined && version > current[0])) return null;
    if (current === undefined && secret.length < MIN_AUTH_SECRET_LENGTH) return null;
    versions.set(version, secret);
  }
  return versions;
}

function deployedAuthSecrets(value: string): [number, string][] | null {
  if (value.trim() === "") return [];
  const entries: [number, string][] = [];
  for (const entry of value.split(",")) {
    const colon = entry.indexOf(":");
    const version = Number.parseInt(entry.slice(0, colon).trim(), 10);
    if (colon === -1 || !Number.isInteger(version)) return null;
    entries.push([version, entry.slice(colon + 1).trim()]);
  }
  return entries;
}

// Both refusals keep stored data readable: docs/features/auth.md, "Rotating the auth secret".
function unsafeAuthSecretChange(
  convex: Runner,
  onDeployment: Set<string>,
  desired: Map<string, string>,
): string | null {
  const read = (name: string): string | null => {
    const got = convex(["env", "get", name]);
    return got.exitCode === 0 ? got.stdout.replace(/\r?\n$/, "") : null;
  };
  const unreadable = (name: string) =>
    `convex env get ${name} failed; cannot check that the change keeps existing data readable.`;

  const secret = desired.get("BETTER_AUTH_SECRET");
  if (secret !== undefined && onDeployment.has("BETTER_AUTH_SECRET")) {
    const current = read("BETTER_AUTH_SECRET");
    if (current === null) return unreadable("BETTER_AUTH_SECRET");
    if (current !== secret) {
      return "BETTER_AUTH_SECRET differs from the value on the Convex deployment, and changing it locks out accounts with two-step sign-in. Restore the previous value and rotate by adding a version to BETTER_AUTH_SECRETS (docs/features/auth.md).";
    }
  }

  const next = desired.get("BETTER_AUTH_SECRETS");
  if (next !== undefined) {
    const current = onDeployment.has("BETTER_AUTH_SECRETS") ? read("BETTER_AUTH_SECRETS") : "";
    if (current === null) return unreadable("BETTER_AUTH_SECRETS");
    const deployed = deployedAuthSecrets(current);
    if (deployed === null) {
      return "BETTER_AUTH_SECRETS on the Convex deployment is not a list of <version>:<secret> entries, so the change cannot be checked. Fix it by hand first (docs/features/auth.md).";
    }
    const nextVersions = parseAuthSecrets(next)!;
    const lost = deployed
      .filter(([version, value]) => nextVersions.get(version) !== value)
      .map(([version]) => `version ${version}`);
    if (lost.length > 0) {
      return `BETTER_AUTH_SECRETS must keep every version already on the Convex deployment, unchanged; missing or different: ${lost.join(", ")}.`;
    }
    const kept = new Map(deployed);
    const weak = [...nextVersions]
      .filter(([, value]) => value.length < MIN_AUTH_SECRET_LENGTH)
      .filter(([version, value]) => kept.get(version) !== value)
      .map(([version]) => `version ${version}`);
    if (weak.length > 0) {
      return `A secret added to BETTER_AUTH_SECRETS must be at least ${MIN_AUTH_SECRET_LENGTH} characters: ${weak.join(", ")}.`;
    }
  }
  return null;
}

function parseStrictBool(
  env: Record<string, string | undefined>,
  name: string,
): { ok: true; value: "true" | "false" | undefined } | { ok: false; error: string } {
  const value = trimmed(env, name);
  if (value === undefined) return { ok: true, value: undefined };
  if (value === "true" || value === "false") return { ok: true, value };
  return { ok: false, error: `${name} must be "true" or "false" when set.` };
}

function parsePositiveInt(
  env: Record<string, string | undefined>,
  name: string,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  const value = trimmed(env, name);
  if (value === undefined) return { ok: true, value: undefined };
  if (/^\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed > 0) return { ok: true, value: String(parsed) };
  }
  return { ok: false, error: `${name} must be a positive integer when set.` };
}

/**
 * Pure. Builds the exact map of Convex deployment env vars to set from CI env, validating
 * half-configured Google OAuth, email provider, and trial quota combinations fail-closed without
 * leaking values.
 */
export function buildProdEnvPlan(env: Record<string, string | undefined>): PlanResult {
  if (!trimmed(env, "CONVEX_DEPLOY_KEY")) {
    return {
      error:
        "CONVEX_DEPLOY_KEY is not set. This script only runs with a Convex deploy key (CI production deploy).",
    };
  }

  const desired = new Map<string, string>();
  const requireOnDeployment: string[] = [];
  const remove: string[] = [];
  const notices: string[] = [];

  const siteUrl = trimmed(env, "SITE_URL", "VITE_WEB_URL");
  if (!siteUrl) {
    return {
      error:
        "SITE_URL (or VITE_WEB_URL) is required to configure Better Auth on the Convex deployment.",
    };
  }
  desired.set("SITE_URL", siteUrl.replace(/\/+$/, ""));

  const authSecret = trimmed(env, "BETTER_AUTH_SECRET");
  if (authSecret) {
    desired.set("BETTER_AUTH_SECRET", authSecret);
  } else {
    requireOnDeployment.push("BETTER_AUTH_SECRET");
  }

  const authSecrets = trimmed(env, "BETTER_AUTH_SECRETS");
  if (authSecrets) {
    if (parseAuthSecrets(authSecrets) === null) {
      return {
        error: `BETTER_AUTH_SECRETS must be "<version>:<secret>" entries separated by commas, each version used once, the highest version first and its secret at least ${MIN_AUTH_SECRET_LENGTH} characters.`,
      };
    }
    desired.set("BETTER_AUTH_SECRETS", authSecrets);
  }

  const proxySecret = trimmed(env, "AUTH_PROXY_SECRET");
  if (proxySecret === undefined) {
    notices.push(
      "AUTH_PROXY_SECRET is not set in GitHub Environment production: every visitor of the web app shares one sign-up and sign-in limit.",
    );
  } else if (proxySecret.length < MIN_AUTH_PROXY_SECRET_LENGTH) {
    return {
      error: `AUTH_PROXY_SECRET must be at least ${MIN_AUTH_PROXY_SECRET_LENGTH} characters when set. Generate one with: openssl rand -base64 48`,
    };
  } else {
    desired.set("AUTH_PROXY_SECRET", proxySecret);
  }

  const googleId = trimmed(env, "GOOGLE_CLIENT_ID");
  const googleSecret = trimmed(env, "GOOGLE_CLIENT_SECRET");
  if ((googleId && !googleSecret) || (!googleId && googleSecret)) {
    const missing = googleId ? "GOOGLE_CLIENT_SECRET" : "GOOGLE_CLIENT_ID";
    return {
      error: `${missing} is missing while the other Google OAuth credential is set. Set both or neither in GitHub Environment production.`,
    };
  }
  if (googleId && googleSecret) {
    desired.set("GOOGLE_CLIENT_ID", googleId);
    desired.set("GOOGLE_CLIENT_SECRET", googleSecret);
  }

  // Unset in CI is `none`, the same as on a fresh deployment (docs/features/env-config.md). Writing
  // it explicitly keeps a previously configured `cloudflare`/`resend` from staying live after the
  // GitHub variable is removed.
  const providerInput = trimmed(env, "EMAIL_PROVIDER")?.toLowerCase();
  const rawProvider = providerInput ?? "none";
  if (!(SUPPORTED_EMAIL_PROVIDERS as readonly string[]).includes(rawProvider)) {
    return {
      error: `EMAIL_PROVIDER has an unsupported value. Supported providers: ${SUPPORTED_EMAIL_PROVIDERS.join(" | ")}.`,
    };
  }

  if (rawProvider === "none") {
    // First, and with no credentials after it: nothing depends on a key that is not there yet.
    desired.set("EMAIL_PROVIDER", "none");
    if (providerInput === undefined) {
      notices.push(
        "EMAIL_PROVIDER is not set in GitHub Environment production: setting it to none (email disabled). Set it to cloudflare or resend to send real mail.",
      );
    }
  } else if (rawProvider === "cloudflare") {
    const accountId = trimmed(env, "CF_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID");
    const apiToken = trimmed(env, "CF_EMAIL_API_TOKEN");
    const mailFrom = trimmed(env, "MAIL_FROM");
    if (!accountId) {
      return {
        error:
          'CF_ACCOUNT_ID (or CLOUDFLARE_ACCOUNT_ID) is required when EMAIL_PROVIDER is "cloudflare".',
      };
    }
    if (!apiToken) {
      return {
        error: 'CF_EMAIL_API_TOKEN is required when EMAIL_PROVIDER is "cloudflare".',
      };
    }
    if (!mailFrom) {
      return {
        error: 'MAIL_FROM is required when EMAIL_PROVIDER is "cloudflare".',
      };
    }
    desired.set("CF_ACCOUNT_ID", accountId);
    desired.set("CF_EMAIL_API_TOKEN", apiToken);
    desired.set("MAIL_FROM", mailFrom);
  } else {
    const apiKey = trimmed(env, "RESEND_API_KEY");
    const mailFrom = trimmed(env, "MAIL_FROM");
    if (!apiKey) {
      return {
        error: 'RESEND_API_KEY is required when EMAIL_PROVIDER is "resend".',
      };
    }
    if (!mailFrom) {
      return {
        error: 'MAIL_FROM is required when EMAIL_PROVIDER is "resend".',
      };
    }
    desired.set("RESEND_API_KEY", apiKey);
    desired.set("MAIL_FROM", mailFrom);
  }

  if (rawProvider !== "none") {
    const replyTo = trimmed(env, "MAIL_REPLY_TO");
    if (replyTo) desired.set("MAIL_REPLY_TO", replyTo);
    // Last: every credential this provider needs is already on the deployment.
    desired.set("EMAIL_PROVIDER", rawProvider);
  }

  const adminKit = planAdminKit(env, desired, notices);
  if (adminKit !== null) return { error: adminKit };

  const signup = planSignupGate(env, desired, remove, notices);
  if (signup !== null) return { error: signup };

  const identity = planInstanceIdentity(env, desired, notices);
  if (identity !== null) return { error: identity };

  const github = planGitHubVariables(env, desired, notices);
  if (github !== null) return { error: github };

  const storage = planAttachmentStorage(env, desired, notices);
  if (storage !== null) return { error: storage };

  const quota = parseStrictBool(env, "STORAGE_QUOTA_ENFORCED");
  if (!quota.ok) return { error: quota.error };
  if (quota.value !== undefined) desired.set("STORAGE_QUOTA_ENFORCED", quota.value);

  // Validate all trial quota vars fail-closed regardless of mode so a bad override is caught at
  // deploy time instead of silently falling back or waiting until sandbox mode flips on.
  const trialMode = parseStrictBool(env, "TRIAL_SANDBOX_MODE");
  if (!trialMode.ok) return { error: trialMode.error };
  let hasTrialOverride = false;
  const trialCaps: [string, string][] = [];
  for (const [name, fallback] of TRIAL_INT_DEFAULTS) {
    const unlimited = fallback === UNLIMITED && trimmed(env, name) === UNLIMITED;
    const parsed = unlimited
      ? { ok: true as const, value: UNLIMITED }
      : parsePositiveInt(env, name);
    if (!parsed.ok) return { error: parsed.error };
    if (parsed.value !== undefined) hasTrialOverride = true;
    trialCaps.push([name, parsed.value ?? fallback]);
  }
  const allowAgentKeys = parseStrictBool(env, "TRIAL_ALLOW_AGENT_KEYS");
  if (!allowAgentKeys.ok) return { error: allowAgentKeys.error };
  if (allowAgentKeys.value !== undefined) hasTrialOverride = true;

  if (trialMode.value === undefined) {
    if (hasTrialOverride) {
      return {
        error:
          'TRIAL_SANDBOX_MODE must be explicitly set to "true" or "false" when trial quota overrides are configured.',
      };
    }
    // Fail-closed: an omitted variable in GitHub never silently disables caps already enabled on
    // Convex prod. Set TRIAL_SANDBOX_MODE=true (Cloud) or false (BYOC) explicitly in GitHub.
    notices.push(
      "TRIAL_SANDBOX_MODE is not set in GitHub Environment production: keeping the existing Convex deployment setting. Set it to true (Rumik Cloud) or false (uncapped) explicitly.",
    );
  } else if (trialMode.value === "true") {
    // Write caps and flags before TRIAL_SANDBOX_MODE=true so a mid-sync failure never enables
    // sandbox mode with stale limits from an earlier deploy.
    for (const [name, value] of trialCaps) desired.set(name, value);
    desired.set("TRIAL_ALLOW_AGENT_KEYS", allowAgentKeys.value ?? "false");
    desired.set("TRIAL_SANDBOX_MODE", "true");
  } else {
    // Explicit "false" deliberately disables trial sandbox mode on the deployment.
    desired.set("TRIAL_SANDBOX_MODE", "false");
  }

  return { desired, requireOnDeployment, remove, notices };
}

/** An https URL; an origin alone when `originOnly`. */
function isHttpsUrl(value: string, originOnly = false): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && (!originOnly || url.origin === value.replace(/\/$/, ""));
}

/**
 * Adds the optional operator waitlist settings to `desired`; returns an error message, or `null`.
 * An unset variable keeps the deployment's value.
 */
function planAdminKit(
  env: Record<string, string | undefined>,
  desired: Map<string, string>,
  notices: string[],
): string | null {
  const secret = trimmed(env, "ADMIN_KIT_SECRET");
  const webhookUrl = trimmed(env, "ADMIN_KIT_APPROVAL_WEBHOOK_URL");
  const webhookSecret = trimmed(env, "ADMIN_KIT_APPROVAL_WEBHOOK_SECRET");
  const issuer = trimmed(env, "ADMIN_KIT_ACCESS_ISSUER");
  for (const [name, value] of [
    ["ADMIN_KIT_SECRET", secret],
    ["ADMIN_KIT_APPROVAL_WEBHOOK_SECRET", webhookSecret],
  ] as const) {
    if (value !== undefined && value.length < MIN_ADMIN_KIT_SECRET_LENGTH) {
      return `${name} must be at least ${MIN_ADMIN_KIT_SECRET_LENGTH} characters when set. Generate one with: openssl rand -base64 48`;
    }
  }
  if (issuer !== undefined && !isHttpsUrl(issuer, true)) {
    return "ADMIN_KIT_ACCESS_ISSUER must be an https origin, such as https://<team>.cloudflareaccess.com.";
  }
  if (webhookUrl !== undefined && !isHttpsUrl(webhookUrl)) {
    return "ADMIN_KIT_APPROVAL_WEBHOOK_URL must be an https URL.";
  }
  if ((webhookUrl === undefined) !== (webhookSecret === undefined)) {
    return "Set ADMIN_KIT_APPROVAL_WEBHOOK_URL and ADMIN_KIT_APPROVAL_WEBHOOK_SECRET together.";
  }
  const before = desired.size;
  for (const [name, value] of [
    ["ADMIN_KIT_ACCESS_ISSUER", issuer],
    ["ADMIN_KIT_ACCESS_AUDIENCE", trimmed(env, "ADMIN_KIT_ACCESS_AUDIENCE")],
    ["ADMIN_KIT_OPERATOR_EMAILS", trimmed(env, "ADMIN_KIT_OPERATOR_EMAILS")],
    ["ADMIN_KIT_TURNSTILE_SECRET", trimmed(env, "ADMIN_KIT_TURNSTILE_SECRET")],
    ["ADMIN_KIT_APPROVAL_WEBHOOK_SECRET", webhookSecret],
    ["ADMIN_KIT_APPROVAL_WEBHOOK_URL", webhookUrl],
    // Last: it turns the routes on, so their settings are already there.
    ["ADMIN_KIT_SECRET", secret],
  ] as const) {
    if (value !== undefined) desired.set(name, value);
  }
  if (secret === undefined && desired.size > before) {
    notices.push(
      "ADMIN_KIT_SECRET is not set in GitHub Environment production, but other ADMIN_KIT_ settings are: keeping the existing Convex deployment value. The operator waitlist answers 404 while the deployment has none.",
    );
  }
  return null;
}

/** Adds the invite-only sign-up and operator settings to `desired` (docs/features/env-config.md). */
function planSignupGate(
  env: Record<string, string | undefined>,
  desired: Map<string, string>,
  remove: string[],
  notices: string[],
): string | null {
  const opsSecret = trimmed(env, "OPS_API_SECRET");
  const opsPrevious = trimmed(env, "OPS_API_SECRET_PREVIOUS");
  if (opsSecret !== undefined && opsSecret.length < MIN_OPS_API_SECRET_LENGTH) {
    return `OPS_API_SECRET must be at least ${MIN_OPS_API_SECRET_LENGTH} characters when set. Generate one with: openssl rand -base64 48`;
  }
  if (opsPrevious !== undefined && opsPrevious.length < MIN_OPS_API_SECRET_LENGTH) {
    return `OPS_API_SECRET_PREVIOUS must be at least ${MIN_OPS_API_SECRET_LENGTH} characters when set. Generate one with: openssl rand -base64 48`;
  }
  if (opsPrevious !== undefined) desired.set("OPS_API_SECRET_PREVIOUS", opsPrevious);
  else remove.push("OPS_API_SECRET_PREVIOUS");
  if (opsSecret !== undefined) desired.set("OPS_API_SECRET", opsSecret);
  else
    notices.push(
      "OPS_API_SECRET is not set in GitHub Environment production: keeping the existing Convex deployment value. The operator API answers 404 while the deployment has none.",
    );

  const inviteOnly = parseStrictBool(env, "SIGNUP_INVITE_ONLY");
  if (!inviteOnly.ok) return inviteOnly.error;
  if (inviteOnly.value === undefined) {
    notices.push(
      "SIGNUP_INVITE_ONLY is not set in GitHub Environment production: keeping the existing Convex deployment setting. Set it to true (invite-only) or false (open sign-up) explicitly.",
    );
  } else {
    // After OPS_API_SECRET: when both are set, the operator route that approves emails is ready
    // before sign-up closes.
    desired.set("SIGNUP_INVITE_ONLY", inviteOnly.value);
    if (inviteOnly.value === "true" && opsSecret === undefined) {
      notices.push(
        "SIGNUP_INVITE_ONLY is true but OPS_API_SECRET is not set here: sign-up closes, and nobody can approve an email through the operator API unless the deployment already has the secret.",
      );
    }
  }

  const requireOperator = parseStrictBool(env, "OPS_REQUIRE_OPERATOR");
  if (!requireOperator.ok) return requireOperator.error;
  if (requireOperator.value === undefined) {
    notices.push(
      "OPS_REQUIRE_OPERATOR is not set in GitHub Environment production: keeping the existing Convex deployment setting. Set it to true (operator email required) or false explicitly.",
    );
  } else {
    desired.set("OPS_REQUIRE_OPERATOR", requireOperator.value);
  }
  return null;
}

/**
 * Adds the optional deployment identity variables to `desired`; returns an error message, or
 * `null`. Each value is validated fail-closed before anything is written, and an unset variable is
 * never written so removing it from GitHub keeps the deployment's existing value (the
 * `SIGNUP_INVITE_ONLY` pattern). A logo URL is a relative path or an absolute URL on the
 * deployment's own origin (`CONVEX_SITE_URL` or `VITE_CONVEX_SITE_URL` in CI); an absolute URL
 * without a known origin is refused rather than trusted unchecked.
 */
function planInstanceIdentity(
  env: Record<string, string | undefined>,
  desired: Map<string, string>,
  notices: string[],
): string | null {
  const name = env.RUMIK_INSTANCE_NAME?.trim();
  if (name === undefined || name === "") {
    notices.push(
      `RUMIK_INSTANCE_NAME is not set in GitHub Environment production: keeping the existing Convex deployment setting. Set the deployment display name (1-${MAX_DEPLOYMENT_NAME_LENGTH} characters) explicitly.`,
    );
  } else {
    if (hasControlCharacters(name)) {
      return "RUMIK_INSTANCE_NAME must not contain control characters.";
    }
    if (name.length > MAX_DEPLOYMENT_NAME_LENGTH) {
      return `RUMIK_INSTANCE_NAME must be 1..${MAX_DEPLOYMENT_NAME_LENGTH} characters after trimming when set.`;
    }
    desired.set("RUMIK_INSTANCE_NAME", name);
  }

  const mode = env.RUMIK_INSTANCE_MODE?.trim();
  if (mode === undefined || mode === "") {
    notices.push(
      "RUMIK_INSTANCE_MODE is not set in GitHub Environment production: keeping the existing Convex deployment setting. Set it to cloud or self-hosted explicitly.",
    );
  } else {
    if (mode !== "cloud" && mode !== "self-hosted") {
      return 'RUMIK_INSTANCE_MODE must be "cloud" or "self-hosted" when set.';
    }
    desired.set("RUMIK_INSTANCE_MODE", mode);
  }

  const logo = env.RUMIK_INSTANCE_LOGO_URL?.trim();
  if (logo === undefined || logo === "") {
    notices.push(
      "RUMIK_INSTANCE_LOGO_URL is not set in GitHub Environment production: keeping the existing Convex deployment setting. Set a relative path or same-origin URL to publish a logo.",
    );
  } else {
    const siteOrigin = trimmed(env, "CONVEX_SITE_URL", "VITE_CONVEX_SITE_URL");
    const valid =
      siteOrigin !== undefined
        ? sanitizeLogoUrl(logo, siteOrigin) !== null
        : logo.startsWith("/") &&
          !logo.startsWith("//") &&
          sanitizeLogoUrl(logo, "https://deployment.invalid") !== null;
    if (!valid) {
      return "RUMIK_INSTANCE_LOGO_URL must be a relative path (starting with /) or a same-origin https URL with no credentials; when absolute, CONVEX_SITE_URL or VITE_CONVEX_SITE_URL must be set to check its origin.";
    }
    desired.set("RUMIK_INSTANCE_LOGO_URL", logo);
  }

  return null;
}

/**
 * Adds the attachment store variables to `desired`; returns an error message, or `null`.
 * The four R2 values are written as a complete set, and `ATTACHMENT_STORE` last so the deployment
 * never selects `r2` before its credentials exist. Unset, the store is written as `convex`: the
 * default must be what the deployment runs when the GitHub variable is removed.
 */
function planAttachmentStorage(
  env: Record<string, string | undefined>,
  desired: Map<string, string>,
  notices: string[],
): string | null {
  const store = (trimmed(env, "ATTACHMENT_STORE") ?? "convex").toLowerCase();
  if (!(SUPPORTED_ATTACHMENT_STORES as readonly string[]).includes(store)) {
    return `ATTACHMENT_STORE has an unsupported value. Supported stores: ${SUPPORTED_ATTACHMENT_STORES.join(" | ")}.`;
  }

  const values = R2_VARIABLES.map((name) => [name, trimmed(env, name)] as const);
  const present = values.filter(([, value]) => value !== undefined);
  if (present.length > 0 && present.length < values.length) {
    const missing = values.filter(([, value]) => value === undefined).map(([name]) => name);
    return `The R2 file store variables are partly set; ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing. Set all four R2_* variables or none in GitHub Environment production.`;
  }
  if (store === "r2" && present.length === 0) {
    return 'ATTACHMENT_STORE is "r2" but the R2_* variables are not set in GitHub Environment production.';
  }

  for (const [name, value] of present) desired.set(name, value!);
  desired.set("ATTACHMENT_STORE", store);
  if (store === "convex" && present.length > 0) {
    notices.push(
      "R2 credentials are set but ATTACHMENT_STORE is convex: new uploads still go to Convex storage.",
    );
  }
  return null;
}

/**
 * Adds the optional GitHub integration variables to `desired`; returns an error message, or `null`.
 * The write order (flag, encryption key, credentials, operators) is a decision in
 * docs/features/env-config.md.
 */
function planGitHubVariables(
  env: Record<string, string | undefined>,
  desired: Map<string, string>,
  notices: string[],
): string | null {
  const credentials = GITHUB_APP_CREDENTIALS.map((name) => [name, trimmed(env, name)] as const);
  const present = credentials.filter(([, value]) => value !== undefined);
  if (present.length > 0 && present.length < credentials.length) {
    const missing = credentials.filter(([, value]) => value === undefined).map(([name]) => name);
    return `The GitHub App credentials are partly set; ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing. Set all six GITHUB_APP_* credentials or none in GitHub Environment production.`;
  }

  const manifestFlag = trimmed(env, "GITHUB_APP_MANIFEST_SETUP_ENABLED")?.toLowerCase();
  if (manifestFlag !== undefined && manifestFlag !== "true" && manifestFlag !== "false") {
    return 'GITHUB_APP_MANIFEST_SETUP_ENABLED must be "true" or "false".';
  }

  desired.set("GITHUB_APP_MANIFEST_SETUP_ENABLED", manifestFlag ?? "false");
  const encryptionKey = trimmed(env, "GITHUB_APP_ENCRYPTION_KEY");
  if (encryptionKey) desired.set("GITHUB_APP_ENCRYPTION_KEY", encryptionKey);
  for (const [name, value] of present) desired.set(name, value!);
  const operators = trimmed(env, "INSTANCE_OPERATOR_EMAILS");
  if (operators) desired.set("INSTANCE_OPERATOR_EMAILS", operators);

  if ((present.length > 0 || manifestFlag === "true") && !encryptionKey) {
    notices.push(
      "GITHUB_APP_ENCRYPTION_KEY is not set: GitHub tokens are encrypted with a key derived from BETTER_AUTH_SECRET, so rotating that secret makes them unreadable.",
    );
  }
  return null;
}

/** Variable names from `convex env list --names-only`, tolerating `NAME=` dotenv-style lines. */
export function parseEnvNames(stdout: string): Set<string> {
  const names = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:=.*)?$/.exec(line);
    if (match) names.add(match[1]!);
  }
  return names;
}

/** Returns the process exit code. Prints key names only — never secret values. */
export function syncProd(options: ProdSyncOptions): number {
  const { convex, processEnv, log } = options;
  const fail = (message: string) => {
    log(`error: ${message}`);
    return 1;
  };

  const plan = buildProdEnvPlan(processEnv);
  if ("error" in plan) return fail(plan.error);

  for (const notice of plan.notices) log(`warning: ${notice}`);

  let onDeployment: Set<string> | null = null;
  const guarded = ["BETTER_AUTH_SECRET", "BETTER_AUTH_SECRETS"].filter((name) =>
    plan.desired.has(name),
  );
  if (plan.requireOnDeployment.length > 0 || plan.remove.length > 0 || guarded.length > 0) {
    const listed = convex(["env", "list", "--names-only"]);
    if (listed.exitCode !== 0) {
      const names = [...new Set([...plan.requireOnDeployment, ...plan.remove, ...guarded])];
      return fail(
        `convex env list failed (exit ${listed.exitCode}); cannot confirm ${names.join(", ")} on the deployment.`,
      );
    }
    onDeployment = parseEnvNames(listed.stdout);
  }

  for (const name of plan.requireOnDeployment) {
    if (onDeployment === null || !onDeployment.has(name)) {
      return fail(
        `${name} is not set in GitHub Environment production and is missing on the Convex deployment. Add ${name} to GitHub Environment production secrets.`,
      );
    }
    log(`  ${name.padEnd(32)} kept on deployment`);
  }

  if (guarded.length > 0) {
    const unsafe = unsafeAuthSecretChange(convex, onDeployment!, plan.desired);
    if (unsafe !== null) return fail(unsafe);
  }

  for (const [name, value] of plan.desired) {
    const current = convex(["env", "get", name]);
    if (current.exitCode === 0 && current.stdout.replace(/\r?\n$/, "") === value) {
      log(`  ${name.padEnd(32)} unchanged`);
      continue;
    }
    const set = convex(["env", "set", name], { stdin: value });
    if (set.exitCode !== 0) {
      return fail(`convex env set ${name} failed (exit ${set.exitCode}).`);
    }
    log(`  ${name.padEnd(32)} set`);
  }

  for (const name of plan.remove) {
    if (onDeployment === null || !onDeployment.has(name)) {
      log(`  ${name.padEnd(32)} unchanged`);
      continue;
    }
    const removed = convex(["env", "remove", name]);
    if (removed.exitCode !== 0) {
      return fail(`convex env remove ${name} failed (exit ${removed.exitCode}).`);
    }
    log(`  ${name.padEnd(32)} removed`);
  }

  return 0;
}

if (import.meta.main) {
  const repoRoot = join(import.meta.dir, "..");
  const convexDir = join(repoRoot, CONVEX_PACKAGE);
  process.exit(
    syncProd({
      convex: spawnRunner(["bunx", "convex"], convexDir),
      processEnv: process.env,
      log: (line) => process.stdout.write(`${line}\n`),
    }),
  );
}
