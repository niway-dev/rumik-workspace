import { deploymentEnv } from "../lib/githubEnv";
import { GITHUB_APP_ENV_KEYS } from "../lib/githubCrypto";
import type { Access } from "../lib/guard";
import { requireMemberActor } from "./access";
import type { ReadCtx } from "./shared";

export type GitHubSetupStatus = {
  configured: boolean;
  /** Where the App's credentials come from; `null` when none are usable. */
  source: "env" | "manifest" | null;
  appSlug: string | null;
  appHtmlUrl: string | null;
  /**
   * May this member start the Manifest Flow? The deployment flag, the owner role and the absence of
   * any config; Layer 9b.2 adds the `INSTANCE_OPERATOR_EMAILS` check where the flow starts.
   */
  manifestSetupAllowed: boolean;
  /** Set when the environment is half-configured: the setup is refused until it is whole or empty. */
  problem: "PARTIAL_ENV_CONFIG" | null;
  /** The workspace's current installation, or `null`. */
  installation: {
    installationId: string;
    accountLogin: string;
    accountType: "Organization" | "User";
    status: "active" | "suspended" | "degraded";
    statusMessage: string | null;
  } | null;
};

/**
 * What the Settings screen needs to show GitHub's state, never a secret: where the App's credentials
 * come from, whether the manifest setup may start, and this workspace's installation. Governance:
 * any active member reads it, an agent never does. The stored config is read for its public fields
 * only (slug, URL); decrypting it is the webhook's and the client's job.
 */
export async function getSetupStatus(
  ctx: ReadCtx,
  access: Access,
  _input: unknown,
): Promise<GitHubSetupStatus> {
  requireMemberActor(access);
  const env = deploymentEnv();
  const present = GITHUB_APP_ENV_KEYS.filter((name) => (env[name]?.trim() ?? "") !== "");
  const stored = await ctx.sys.db
    .query("githubAppConfig")
    .withIndex("by_singleton", (q) => q.eq("singletonKey", "default"))
    .first();

  let status: Pick<
    GitHubSetupStatus,
    "configured" | "source" | "appSlug" | "appHtmlUrl" | "problem"
  >;
  if (present.length === GITHUB_APP_ENV_KEYS.length) {
    const slug = env.GITHUB_APP_SLUG!.trim();
    status = {
      configured: true,
      source: "env",
      appSlug: slug,
      appHtmlUrl: `https://github.com/apps/${encodeURIComponent(slug)}`,
      problem: null,
    };
  } else if (present.length > 0) {
    status = {
      configured: false,
      source: null,
      appSlug: null,
      appHtmlUrl: null,
      problem: "PARTIAL_ENV_CONFIG",
    };
  } else if (stored !== null) {
    status = {
      configured: true,
      source: "manifest",
      appSlug: stored.slug,
      appHtmlUrl: stored.htmlUrl,
      problem: null,
    };
  } else {
    status = { configured: false, source: null, appSlug: null, appHtmlUrl: null, problem: null };
  }

  const installations = await ctx.db
    .query("githubInstallations")
    .withIndex("by_ws", (q) => q.eq("workspaceId", access.workspaceId))
    .collect();
  const current = installations.find((row) => row.status !== "removed");

  return {
    ...status,
    manifestSetupAllowed:
      env.GITHUB_APP_MANIFEST_SETUP_ENABLED === "true" &&
      access.isOwner &&
      !status.configured &&
      status.problem === null,
    installation:
      current === undefined
        ? null
        : {
            installationId: current.installationId,
            accountLogin: current.accountLogin,
            accountType: current.accountType,
            status: current.status as "active" | "suspended" | "degraded",
            statusMessage: current.statusMessage ?? null,
          },
  };
}
