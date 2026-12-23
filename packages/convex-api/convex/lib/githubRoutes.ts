import type { HttpRouter } from "convex/server";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";
import { readLimited } from "./agentTransport";
import { GitHubSetupError, convertManifestCode, exchangeOAuthCode } from "./githubClient";
import {
  encryptField,
  encryptionSecretsFrom,
  resolveGitHubAppCredentials,
  verifyWebhookSignature,
} from "./githubCrypto";
import { deploymentEnv } from "./githubEnv";
import { loadGitHubRuntime } from "./githubRuntime";
import {
  buildConfirmRedirect,
  isOAuthStateShape,
  mintOAuthState,
  oauthCallbackUrl,
} from "./githubSetup";
import { MAX_WEBHOOK_BODY_BYTES, classifyWebhook } from "./githubWebhook";
import { hashToken } from "./tokens";

export type GitHubRouteDef = {
  /** Display name, and the key `githubRoute` dispatches on. */
  name: string;
  method: "GET" | "POST";
  path: string;
};

/**
 * Every route the GitHub integration registers, beside Better Auth's and `AGENT_ROUTES`.
 * `tests/agentRoutes.test.ts` accepts exactly these and checks that no path is also an agent route.
 * None carries a Convex or agent credential: the webhook is authenticated by its HMAC signature,
 * and the two callbacks by the single-use confirmation `state` they were minted with (the browser
 * that arrives holds no session here; `github:confirmFlow` binds the result to the signed-in user).
 */
export const GITHUB_ROUTES: readonly GitHubRouteDef[] = [
  { name: "webhook", method: "POST", path: "/webhooks/github" },
  { name: "manifestCallback", method: "GET", path: "/integrations/github/manifest/callback" },
  { name: "oauthCallback", method: "GET", path: "/integrations/github/oauth/callback" },
];

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

function json(status: number, payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

/**
 * `POST /webhooks/github`, in this order: the raw bytes (at most 5 MiB, else 413), the three
 * headers (else 400), the App's webhook secret (none or a broken config: 503), the HMAC over the
 * raw bytes (else 401), the payload's routing fields, a skip of every delivery not worth a row
 * (`200 { skipped }`, no database write), then `ingestWebhook` and `200`. Nothing before the
 * signature check touches the database except the read of the stored App config.
 */
export const webhookHandler = httpAction(async (ctx, request) => {
  const bytes = await readLimited(request, MAX_WEBHOOK_BODY_BYTES);
  if (bytes === null) return json(413, { ok: false, error: "payload_too_large" });

  const signature = request.headers.get("x-hub-signature-256");
  const deliveryId = request.headers.get("x-github-delivery");
  const event = request.headers.get("x-github-event");
  if (signature === null || !deliveryId || !event) {
    return json(400, { ok: false, error: "missing_headers" });
  }

  // Lazy: a deployment configured by environment variables never reads the stored config.
  const credentials = await resolveGitHubAppCredentials(deploymentEnv(), () =>
    ctx.runQuery(internal.githubInternal.getAppConfig, {}),
  );
  if (credentials.status !== "ok") return json(503, { ok: false, error: "not_configured" });

  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  if (!(await verifyWebhookSignature(credentials.credentials.webhookSecret, body, signature))) {
    return json(401, { ok: false, error: "invalid_signature" });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }
  const classified = classifyWebhook(event, payload);
  if (!classified.ingest) return json(200, { ok: true, skipped: true });

  const { deduplicated } = await ctx.runMutation(internal.githubInternal.ingestWebhook, {
    deliveryId,
    event: classified.event,
    ...(classified.action !== undefined && { action: classified.action }),
    ...(classified.installationId !== undefined && { installationId: classified.installationId }),
    ...(classified.repoExternalId !== undefined && { repoExternalId: classified.repoExternalId }),
    ...(classified.prNumber !== undefined && { prNumber: classified.prNumber }),
  });
  return json(200, deduplicated ? { ok: true, deduplicated: true } : { ok: true });
});

// ---- the setup callbacks (Layer 9b.2) -------------------------------------------------------------

/** The callback's closed set of failure codes: the browser lands on the Settings page with one. */
type CallbackError =
  | "invalid_state"
  | "not_configured"
  | "manifest_conversion_failed"
  | "encryption_unavailable"
  | "oauth_exchange_failed"
  | "installation_not_accessible"
  | "org_admin_required"
  | "installation_unavailable"
  | "setup_action_unsupported"
  | "github_unavailable";

const NO_STORE = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location, ...NO_STORE } });
}

/**
 * A callback that has a state it can route: the browser goes back to the Settings page with
 * `github_confirm` (the page then confirms) or `github_error`. A callback without a usable state
 * is a plain `400`: there is no page it is entitled to be sent to.
 */
function callbackOutcome(
  state: { returnPath: string },
  params: { github_confirm: string } | { github_error: CallbackError },
): Response {
  const siteUrl = deploymentEnv().SITE_URL?.trim();
  if (!siteUrl) return json(503, { ok: false, error: "site_url_not_set" });
  return redirect(buildConfirmRedirect(siteUrl, state.returnPath, params));
}

const invalidRequest = () => json(400, { ok: false, error: "invalid_state" });

/**
 * `GET /integrations/github/manifest/callback?code&state`: GitHub sends the browser here once the
 * operator created the App. It trades the one-time `code` for the App's credentials, encrypts the
 * private key and the two secrets (AES-256-GCM, field name as AAD), parks them on the state and
 * sends the browser to the Settings page to confirm. Nothing is written to `githubAppConfig` here:
 * only the signed-in owner's `github:confirmFlow` does that.
 */
export const manifestCallbackHandler = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (code === null || !isOAuthStateShape(state)) return invalidRequest();
  const stateHash = await hashToken(state);
  const kinds = ["manifest" as const];
  const open = await ctx.runQuery(internal.githubInternal.getOAuthStateForCallback, {
    stateHash,
    kinds,
  });
  if (open === null) return invalidRequest();

  // Before the one-time code is spent: a deployment with no key cannot store what GitHub returns.
  const secrets = encryptionSecretsFrom(deploymentEnv());
  if (secrets.dedicated === undefined && secrets.auth === undefined) {
    return callbackOutcome(open, { github_error: "encryption_unavailable" });
  }
  let conversion;
  try {
    conversion = await convertManifestCode(code);
  } catch (error) {
    const reason: CallbackError =
      error instanceof GitHubSetupError ? error.code : "manifest_conversion_failed";
    return callbackOutcome(open, { github_error: reason });
  }
  let pendingResult;
  try {
    pendingResult = {
      appId: String(conversion.id),
      slug: conversion.slug,
      htmlUrl: conversion.html_url,
      clientId: conversion.client_id,
      encryptedPem: await encryptField(secrets, "pem", conversion.pem),
      encryptedWebhookSecret: await encryptField(
        secrets,
        "webhookSecret",
        conversion.webhook_secret,
      ),
      encryptedClientSecret: await encryptField(secrets, "clientSecret", conversion.client_secret),
    };
  } catch {
    return callbackOutcome(open, { github_error: "encryption_unavailable" });
  }
  const confirm = await mintOAuthState();
  const completed = await ctx.runMutation(internal.githubInternal.completeOAuthCallback, {
    stateHash,
    confirmHash: confirm.hash,
    kinds,
    pendingResult,
  });
  if (!completed) return invalidRequest();
  return callbackOutcome(open, { github_confirm: confirm.token });
});

/**
 * `GET /integrations/github/oauth/callback?code&state[&installation_id&setup_action]`: one callback
 * for both the install step (the App's `request_oauth_on_install` makes GitHub ignore the setup URL
 * and send the OAuth callback instead) and a member's own GitHub authorization. The `code` is traded
 * for a user token that lives in this function only: it proves who the GitHub user is and which
 * installations they can reach, then it is dropped. The verified result (ids and logins) is parked
 * on the state; `github:confirmFlow` commits it for the signed-in user the state was minted for.
 */
export const oauthCallbackHandler = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  if (!isOAuthStateShape(state)) return invalidRequest();
  const stateHash = await hashToken(state);
  const kinds = ["install" as const, "user_oauth" as const];
  const open = await ctx.runQuery(internal.githubInternal.getOAuthStateForCallback, {
    stateHash,
    kinds,
  });
  if (open === null) return invalidRequest();

  // A cancelled authorization (`error=access_denied`) or a request to an org owner
  // (`setup_action=request`) arrives without a code: send the browser back with a reason.
  const code = url.searchParams.get("code");
  if (code === null || url.searchParams.has("error")) {
    return callbackOutcome(open, {
      github_error:
        url.searchParams.get("setup_action") === "request"
          ? "setup_action_unsupported"
          : "oauth_exchange_failed",
    });
  }
  // The installation parameters are checked before the one-time code is spent.
  const installationId = url.searchParams.get("installation_id") ?? "";
  if (open.kind === "install") {
    const setupAction = url.searchParams.get("setup_action") ?? "";
    if (!/^\d{1,20}$/.test(installationId)) {
      return callbackOutcome(open, { github_error: "installation_unavailable" });
    }
    if (setupAction !== "install" && setupAction !== "update") {
      return callbackOutcome(open, { github_error: "setup_action_unsupported" });
    }
  }

  const runtime = await loadGitHubRuntime(ctx);
  if (runtime.status !== "ok") return callbackOutcome(open, { github_error: "not_configured" });

  let userToken: string;
  try {
    userToken = await exchangeOAuthCode({
      clientId: runtime.credentials.clientId,
      clientSecret: runtime.credentials.clientSecret,
      code,
      redirectUri: oauthCallbackUrl(deploymentEnv().CONVEX_SITE_URL ?? ""),
    });
  } catch {
    return callbackOutcome(open, { github_error: "oauth_exchange_failed" });
  }

  let pendingResult: Record<string, string>;
  try {
    if (open.kind === "install") {
      const setupAction = url.searchParams.get("setup_action") ?? "";
      // The user must reach this installation themselves: a forged `installation_id` in the URL
      // proves nothing, the user token does.
      const reachable = await runtime.client.listUserInstallationIds(userToken);
      if (!reachable.includes(installationId)) {
        return callbackOutcome(open, { github_error: "installation_not_accessible" });
      }
      const installation = await runtime.client.getInstallation(installationId);
      const accountType = installation.account?.type;
      if (
        typeof installation.account?.login !== "string" ||
        installation.account.login === "" ||
        typeof installation.suspended_at === "string" ||
        (accountType !== "Organization" && accountType !== "User")
      ) {
        return callbackOutcome(open, { github_error: "installation_unavailable" });
      }
      // For an organization installation, reaching a repo is not enough: a non-admin member must
      // not be able to bind the organization to their own workspace before an org admin does.
      if (accountType === "Organization") {
        const role = await runtime.client.getUserOrgMembershipRole(
          userToken,
          installation.account.login,
        );
        if (role !== "admin") {
          return callbackOutcome(open, { github_error: "org_admin_required" });
        }
      } else {
        // A personal installation belongs to one GitHub user. A collaborator on its repositories
        // reaches it too, so only that user may bind it.
        const ownerId = installation.account.id;
        if (ownerId === undefined || !Number.isSafeInteger(ownerId) || ownerId <= 0) {
          return callbackOutcome(open, { github_error: "installation_unavailable" });
        }
        const user = await runtime.client.getAuthenticatedUser(userToken);
        if (!Number.isSafeInteger(user.id) || user.id <= 0) {
          return callbackOutcome(open, { github_error: "github_unavailable" });
        }
        if (user.id !== ownerId) {
          return callbackOutcome(open, { github_error: "installation_not_accessible" });
        }
      }
      pendingResult = {
        installationId,
        accountLogin: installation.account.login,
        accountType,
        setupAction,
      };
    } else {
      const user = await runtime.client.getAuthenticatedUser(userToken);
      if (!Number.isSafeInteger(user.id) || typeof user.login !== "string" || user.login === "") {
        return callbackOutcome(open, { github_error: "github_unavailable" });
      }
      pendingResult = { externalUserId: String(user.id), login: user.login };
    }
  } catch {
    return callbackOutcome(open, { github_error: "github_unavailable" });
  }

  const confirm = await mintOAuthState();
  const completed = await ctx.runMutation(internal.githubInternal.completeOAuthCallback, {
    stateHash,
    confirmHash: confirm.hash,
    kinds,
    pendingResult,
  });
  if (!completed) return invalidRequest();
  return callbackOutcome(open, { github_confirm: confirm.token });
});

const HANDLERS: Record<string, ReturnType<typeof httpAction>> = {
  webhook: webhookHandler,
  manifestCallback: manifestCallbackHandler,
  oauthCallback: oauthCallbackHandler,
};

/** Registers one `GITHUB_ROUTES` entry. `http.ts` calls it for each, with no auth context of its own. */
export function githubRoute(http: HttpRouter, def: GitHubRouteDef): void {
  const handler = HANDLERS[def.name];
  if (handler === undefined) throw new Error(`No handler for GitHub route ${def.name}`);
  http.route({ path: def.path, method: def.method, handler });
}
