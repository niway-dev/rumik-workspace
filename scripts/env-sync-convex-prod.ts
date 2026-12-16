/**
 * `bun run env:sync-convex:prod`: syncs Convex production deployment variables from process.env
 * (populated from GitHub Environment `production` secrets and variables in `deploy-production.yml`).
 *
 * Requires `CONVEX_DEPLOY_KEY` so it can never target a local dev deployment. Validates optional
 * Google OAuth and pluggable email provider settings (`cloudflare` | `resend` | `none`) fail-closed
 * before writing anything, pipes every value through stdin (never argv), and prints key names only.
 *
 * Write order matters because `readEmailConfig` throws on a selected provider with a missing
 * credential: a provider's credentials and `MAIL_FROM` are written before `EMAIL_PROVIDER`, and
 * switching to `none` writes `EMAIL_PROVIDER` first, so a mid-sync failure never leaves live
 * production email half-configured. `desired` is a Map whose insertion order is the write order.
 */
import { join } from "node:path";

import { spawnRunner, type Runner } from "./infisical";

export const CONVEX_PACKAGE = "packages/convex-api";
const SUPPORTED_EMAIL_PROVIDERS = ["none", "cloudflare", "resend"] as const;
/** Must match `DEFAULT_TRIAL_LIMITS` in `packages/convex-api/convex/lib/trialQuotas.ts`. */
const TRIAL_INT_DEFAULTS = [
  ["TRIAL_MAX_WORKSPACES", "1"],
  ["TRIAL_MAX_MEMBERS_PER_WORKSPACE", "3"],
  ["TRIAL_MAX_ISSUES_PER_WORKSPACE", "500"],
  ["TRIAL_MAX_DOCS_PER_WORKSPACE", "50"],
] as const;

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

  // Validate all trial quota vars fail-closed regardless of mode so a bad override is caught at
  // deploy time instead of silently falling back or waiting until sandbox mode flips on.
  const trialMode = parseStrictBool(env, "TRIAL_SANDBOX_MODE");
  if (!trialMode.ok) return { error: trialMode.error };
  let hasTrialOverride = false;
  const trialCaps: [string, string][] = [];
  for (const [name, fallback] of TRIAL_INT_DEFAULTS) {
    const parsed = parsePositiveInt(env, name);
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

  return { desired, requireOnDeployment, notices };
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

  if (plan.requireOnDeployment.length > 0) {
    // Names only: the list never carries a value, and a missing variable cannot pass for an
    // empty `env get` answer (whose exit code differs between CLI versions).
    const listed = convex(["env", "list", "--names-only"]);
    if (listed.exitCode !== 0) {
      return fail(
        `convex env list failed (exit ${listed.exitCode}); cannot confirm ${plan.requireOnDeployment.join(", ")} on the deployment.`,
      );
    }
    const onDeployment = parseEnvNames(listed.stdout);
    for (const name of plan.requireOnDeployment) {
      if (!onDeployment.has(name)) {
        return fail(
          `${name} is not set in GitHub Environment production and is missing on the Convex deployment. Add ${name} to GitHub Environment production secrets.`,
        );
      }
      log(`  ${name.padEnd(32)} kept on deployment`);
    }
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
