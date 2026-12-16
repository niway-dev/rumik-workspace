/**
 * Builds the GitHub App client inside an action or an HTTP action: the credentials by the
 * environment-first precedence, the encryption secrets, and the installation token cache backed by
 * the `githubInstallationTokens` table. Kept out of `githubClient.ts` so that file touches no
 * database and no environment.
 */
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { createGitHubClient, type GitHubClient } from "./githubClient";
import {
  encryptionSecretsFrom,
  resolveGitHubAppCredentials,
  type EncryptionSecrets,
  type GitHubAppCredentials,
} from "./githubCrypto";
import { deploymentEnv } from "./githubEnv";

export type GitHubRuntime =
  | {
      status: "ok";
      credentials: GitHubAppCredentials;
      secrets: EncryptionSecrets;
      client: GitHubClient;
    }
  | {
      status: "unavailable";
      code: "UNCONFIGURED" | "PARTIAL_ENV_CONFIG" | "CONFIG_DECRYPT_FAILED";
    };

export async function loadGitHubRuntime(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation">,
  fetchImpl?: typeof fetch,
): Promise<GitHubRuntime> {
  const env = deploymentEnv();
  const resolved = await resolveGitHubAppCredentials(env, () =>
    ctx.runQuery(internal.githubInternal.getAppConfig, {}),
  );
  if (resolved.status === "unconfigured") return { status: "unavailable", code: "UNCONFIGURED" };
  if (resolved.status === "invalid") return { status: "unavailable", code: resolved.code };
  const secrets = encryptionSecretsFrom(env);
  const client = createGitHubClient({
    credentials: resolved.credentials,
    secrets,
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
    tokenStore: {
      get: (installationId) =>
        ctx.runQuery(internal.githubInternal.getInstallationToken, { installationId }),
      put: async (installationId, value) => {
        await ctx.runMutation(internal.githubInternal.putInstallationToken, {
          installationId,
          ...value,
        });
      },
    },
  });
  return { status: "ok", credentials: resolved.credentials, secrets, client };
}
