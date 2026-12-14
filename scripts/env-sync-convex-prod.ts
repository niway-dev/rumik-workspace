/**
 * `bun run env:sync-convex:prod`: syncs Convex production deployment variables from process.env
 * (populated from GitHub Environment `production` secrets and variables in `deploy-production.yml`).
 *
 * Requires `CONVEX_DEPLOY_KEY` so it can never target a local dev deployment. Validates optional
 * Google OAuth and pluggable email provider settings (`cloudflare` | `resend` | `none`) fail-closed
 * before writing anything, pipes every value through stdin (never argv), and prints key names only.
 */
import { join } from "node:path";

import { spawnRunner, type Runner } from "./infisical";

export const CONVEX_PACKAGE = "packages/convex-api";
const SUPPORTED_EMAIL_PROVIDERS = ["none", "cloudflare", "resend"] as const;

export type ProdSyncOptions = {
  convex: Runner;
  processEnv: Record<string, string | undefined>;
  log: (line: string) => void;
};

type PlanResult =
  | {
      desired: Map<string, string>;
      requireOnDeployment: string[];
    }
  | { error: string };

function trimmed(env: Record<string, string | undefined>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

/**
 * Pure. Builds the exact map of Convex deployment env vars to set from CI env, validating
 * half-configured Google OAuth and email provider combinations fail-closed without leaking values.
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

  const rawProvider = trimmed(env, "EMAIL_PROVIDER")?.toLowerCase();
  if (rawProvider !== undefined) {
    if (!(SUPPORTED_EMAIL_PROVIDERS as readonly string[]).includes(rawProvider)) {
      return {
        error: `EMAIL_PROVIDER has an unsupported value. Supported providers: ${SUPPORTED_EMAIL_PROVIDERS.join(" | ")}.`,
      };
    }
    desired.set("EMAIL_PROVIDER", rawProvider);

    if (rawProvider === "cloudflare") {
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
    } else if (rawProvider === "resend") {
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

    const replyTo = trimmed(env, "MAIL_REPLY_TO");
    if (replyTo && rawProvider !== "none") {
      desired.set("MAIL_REPLY_TO", replyTo);
    }
  }

  return { desired, requireOnDeployment };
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

  for (const name of plan.requireOnDeployment) {
    const existing = convex(["env", "get", name]);
    if (existing.exitCode !== 0 || !existing.stdout.trim()) {
      return fail(
        `${name} is not set in GitHub Environment production and is missing on the Convex deployment. Add ${name} to GitHub Environment production secrets.`,
      );
    }
    log(`  ${name.padEnd(24)} kept on deployment`);
  }

  for (const [name, value] of plan.desired) {
    const current = convex(["env", "get", name]);
    if (current.exitCode === 0 && current.stdout.replace(/\r?\n$/, "") === value) {
      log(`  ${name.padEnd(24)} unchanged`);
      continue;
    }
    const set = convex(["env", "set", name], { stdin: value });
    if (set.exitCode !== 0) {
      return fail(`convex env set ${name} failed (exit ${set.exitCode}).`);
    }
    log(`  ${name.padEnd(24)} set`);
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
