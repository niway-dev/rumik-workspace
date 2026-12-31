import { newLogicalId } from "@rumik/domain/scope";
import type { GenericDatabaseWriter, Scheduler } from "convex/server";
import { internal } from "../_generated/api";
import type { DataModel } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import { GITHUB_APP_ENV_KEYS } from "../lib/githubCrypto";
import { deploymentEnv, isCloudInstance } from "../lib/githubEnv";
import { ensureDefaultRules } from "../lib/githubDefaultRules";
import { liveInstallations } from "../lib/githubInstallations";
import {
  OAUTH_STATE_TTL_MS,
  buildManifest,
  isOAuthStateShape,
  isOperatorAllowed,
  mintOAuthState,
  oauthCallbackUrl,
  parseOrgLogin,
  validateReturnPath,
} from "../lib/githubSetup";
import type { Access } from "../lib/guard";
import { hashToken } from "../lib/tokens";
import { requireMemberActor, requireOwner } from "./access";
import type { ReadCtx } from "./shared";

export type GitHubWriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  scheduler: Scheduler;
  sys: {
    db: GenericDatabaseWriter<DataModel>;
    upsertExternalIdentity: (input: {
      externalUserId: string;
      login: string;
    }) => Promise<{ id: string; created: boolean }>;
    archiveOwnExternalIdentity: () => Promise<boolean>;
    githubInstallationBindings: (
      installationId: string,
    ) => Promise<{ id: string; workspaceId: string; status: string }[]>;
  };
};

export type GitHubInstallationView = {
  installationId: string;
  accountLogin: string;
  accountType: "Organization" | "User";
  status: "active" | "suspended" | "degraded";
  statusMessage: string | null;
};

export type GitHubSetupStatus = {
  configured: boolean;
  /** `cloud`: the operators own the App, so the screens never show how to set one up. */
  instanceMode: "cloud" | "self-hosted";
  /** Where the App's credentials come from; `null` when none are usable. */
  source: "env" | "manifest" | null;
  appSlug: string | null;
  appHtmlUrl: string | null;
  /**
   * May this member start the Manifest Flow? Never on Rumik Cloud; the deployment flag, the owner role, the member's
   * address on the `INSTANCE_OPERATOR_EMAILS` list (when it is set) and the absence of any config:
   * the same gate `startManifestSetup` and `confirmFlow` enforce.
   */
  manifestSetupAllowed: boolean;
  /** Set when the environment is half-configured: the setup is refused until it is whole or empty. */
  problem: "PARTIAL_ENV_CONFIG" | null;
  /** The GitHub accounts this workspace connected, oldest first. */
  installations: GitHubInstallationView[];
  /** The first of `installations`, or `null`: released desktop apps read only this field. */
  installation: GitHubInstallationView | null;
};

/**
 * What the Settings screen needs to show GitHub's state, never a secret: where the App's credentials
 * come from, whether the manifest setup may start, and this workspace's installations. Governance:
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

  const installations = (await liveInstallations(ctx.db, access.workspaceId)).map(
    (row): GitHubInstallationView => ({
      installationId: row.installationId,
      accountLogin: row.accountLogin,
      accountType: row.accountType,
      status: row.status as GitHubInstallationView["status"],
      statusMessage: row.statusMessage ?? null,
    }),
  );

  return {
    ...status,
    instanceMode: isCloudInstance() ? "cloud" : "self-hosted",
    manifestSetupAllowed:
      !isCloudInstance() &&
      env.GITHUB_APP_MANIFEST_SETUP_ENABLED === "true" &&
      access.isOwner &&
      isOperatorAllowed(env.INSTANCE_OPERATOR_EMAILS, access.member.email) &&
      !status.configured &&
      status.problem === null,
    installations,
    installation: installations[0] ?? null,
  };
}

// ---- Layer 9b.2: setup, the confirmation step, the installation and the GitHub identity ----------

const CONFIRMATION_NOT_FOUND = "This GitHub confirmation expired or was already used. Start again.";

/** The App's public side (never a secret): where it comes from and the ids a start link needs. */
async function appPublicInfo(ctx: ReadCtx): Promise<{
  configured: boolean;
  anyEnv: boolean;
  hasStored: boolean;
  slug: string | null;
  clientId: string | null;
}> {
  const env = deploymentEnv();
  const present = GITHUB_APP_ENV_KEYS.filter((name) => (env[name]?.trim() ?? "") !== "");
  const stored = await ctx.sys.db
    .query("githubAppConfig")
    .withIndex("by_singleton", (q) => q.eq("singletonKey", "default"))
    .first();
  if (present.length === GITHUB_APP_ENV_KEYS.length) {
    return {
      configured: true,
      anyEnv: true,
      hasStored: stored !== null,
      slug: env.GITHUB_APP_SLUG!.trim(),
      clientId: env.GITHUB_APP_CLIENT_ID!.trim(),
    };
  }
  if (present.length === 0 && stored !== null) {
    return {
      configured: true,
      anyEnv: false,
      hasStored: true,
      slug: stored.slug,
      clientId: stored.clientId,
    };
  }
  // Half-configured, or nothing: no start link works (a partial environment never falls back).
  return {
    configured: false,
    anyEnv: present.length > 0,
    hasStored: stored !== null,
    slug: null,
    clientId: null,
  };
}

/** The deployment's two public base URLs; a missing one is a deployment fault, named so the operator can fix it. */
function siteUrls(): { siteUrl: string; convexSiteUrl: string } {
  const env = deploymentEnv();
  const siteUrl = env.SITE_URL?.trim();
  const convexSiteUrl = env.CONVEX_SITE_URL?.trim();
  if (!siteUrl) throw appError("INTERNAL", "SITE_URL is not set on this deployment.");
  if (!convexSiteUrl) throw appError("INTERNAL", "CONVEX_SITE_URL is not set on this deployment.");
  return { siteUrl, convexSiteUrl };
}

function requireReturnPath(value: unknown): string {
  if (!validateReturnPath(value)) {
    throw appError("VALIDATION", "returnPath must be a /w/ path of this app", {
      field: "returnPath",
    });
  }
  return value;
}

/** The checks every Manifest step repeats: not Rumik Cloud, the deployment flag, the operator list. */
function requireManifestOperator(access: Access): void {
  if (isCloudInstance()) {
    throw appError("FORBIDDEN", "Rumik Cloud uses its own GitHub App");
  }
  const env = deploymentEnv();
  if (env.GITHUB_APP_MANIFEST_SETUP_ENABLED !== "true") {
    throw appError("FORBIDDEN", "Manifest setup is disabled on this deployment");
  }
  if (!isOperatorAllowed(env.INSTANCE_OPERATOR_EMAILS, access.member.email)) {
    throw appError("FORBIDDEN", "Only an instance operator can set up the GitHub App");
  }
}

async function requireNoAppConfig(ctx: ReadCtx): Promise<void> {
  const info = await appPublicInfo(ctx);
  if (info.anyEnv || info.hasStored) {
    throw appError("CONFLICT", "A GitHub App is already set up on this deployment.", {
      field: "githubApp",
    });
  }
}

/** Mints a confirmation state (15 minutes), storing only its hash, and drops a few expired ones. */
async function insertState(
  ctx: GitHubWriteCtx,
  access: Access,
  kind: "manifest" | "install" | "user_oauth",
  returnPath: string,
): Promise<string> {
  const now = Date.now();
  const expired = await ctx.sys.db
    .query("githubOAuthStates")
    .withIndex("by_expires", (q) => q.lt("expiresAt", now))
    .take(20);
  for (const row of expired) await ctx.sys.db.delete(row._id);
  const { token, hash } = await mintOAuthState();
  await ctx.sys.db.insert("githubOAuthStates", {
    stateHash: hash,
    kind,
    workspaceId: access.workspaceId,
    memberId: access.member.id,
    userId: access.member.userId,
    returnPath,
    expiresAt: now + OAUTH_STATE_TTL_MS,
  });
  return token;
}

/**
 * Starts the operator-gated Manifest Flow: owner only, the deployment flag on, the caller on the
 * `INSTANCE_OPERATOR_EMAILS` list when it is set, and no App configured yet (environment or stored).
 * Returns the GitHub page to post to and the manifest JSON to post; the callback and
 * `confirmFlow` finish it.
 */
export async function startManifestSetup(
  ctx: GitHubWriteCtx,
  access: Access,
  input: { orgLogin?: string; isPublic?: boolean; returnPath?: string },
): Promise<{ formActionUrl: string; manifestJson: string }> {
  requireMemberActor(access);
  requireOwner(access);
  requireManifestOperator(access);
  await requireNoAppConfig(ctx);
  const returnPath = requireReturnPath(input?.returnPath);
  const orgLogin = parseOrgLogin(input.orgLogin);
  if (orgLogin === null) {
    throw appError("VALIDATION", "orgLogin is not a GitHub organization login", {
      field: "orgLogin",
    });
  }
  const { siteUrl, convexSiteUrl } = siteUrls();
  const state = await insertState(ctx, access, "manifest", returnPath);
  const { manifest, formActionUrl } = buildManifest({
    siteUrl,
    convexSiteUrl,
    state,
    ...(orgLogin === undefined ? {} : { orgLogin }),
    ...(input.isPublic === undefined ? {} : { isPublic: input.isPublic }),
  });
  return { formActionUrl, manifestJson: JSON.stringify(manifest) };
}

/** Owner only: the GitHub page where the App is installed on an account or organization. */
export async function startInstallation(
  ctx: GitHubWriteCtx,
  access: Access,
  input: { returnPath?: string },
): Promise<{ installUrl: string }> {
  requireMemberActor(access);
  requireOwner(access);
  const info = await appPublicInfo(ctx);
  if (!info.configured || info.slug === null) {
    throw appError("VALIDATION", "The GitHub App is not set up yet", { field: "githubApp" });
  }
  const returnPath = requireReturnPath(input?.returnPath);
  const state = await insertState(ctx, access, "install", returnPath);
  return {
    installUrl: `https://github.com/apps/${encodeURIComponent(info.slug)}/installations/new?state=${encodeURIComponent(state)}`,
  };
}

/** Any active member: the GitHub authorization page that proves which GitHub account is theirs. */
export async function startUserOAuth(
  ctx: GitHubWriteCtx,
  access: Access,
  input: { returnPath?: string },
): Promise<{ authorizeUrl: string }> {
  requireMemberActor(access);
  const info = await appPublicInfo(ctx);
  if (!info.configured || info.clientId === null) {
    throw appError("VALIDATION", "The GitHub App is not set up yet", { field: "githubApp" });
  }
  const returnPath = requireReturnPath(input?.returnPath);
  const { convexSiteUrl } = siteUrls();
  const state = await insertState(ctx, access, "user_oauth", returnPath);
  const params = new URLSearchParams({
    client_id: info.clientId,
    redirect_uri: oauthCallbackUrl(convexSiteUrl),
    state,
  });
  return { authorizeUrl: `https://github.com/login/oauth/authorize?${params.toString()}` };
}

export type ConfirmFlowResult =
  | { kind: "manifest"; slug: string }
  | { kind: "install"; installationId: string; accountLogin: string }
  | { kind: "user_oauth"; login: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (record: Record<string, unknown>, key: string): string => {
  const value = record[key];
  if (typeof value !== "string" || value === "") {
    throw appError("INTERNAL", "The stored GitHub result is incomplete");
  }
  return value;
};

/**
 * The second step of every setup flow: the signed-in member, on the Settings page the callback
 * redirected to, hands back the confirmation token and GitHub's verified result is committed. The
 * token is not the `state` that started the flow (whoever started it knows that one, and may have
 * handed the GitHub URL to someone else): the callback replaced it with a fresh one that only the
 * browser it redirected learns. So a link forged to make a victim finish an attacker's flow leaves
 * the attacker with nothing to confirm, and the victim's own session is refused (`FORBIDDEN`) since
 * it is not the user the flow was minted for. A refusal leaves the token intact (a thrown error
 * rolls back, so "burn on mismatch" would not survive anyway). Single use: success stamps
 * `consumedAt` and wipes the parked result.
 */
export async function confirmFlow(
  ctx: GitHubWriteCtx,
  access: Access,
  input: { state?: string },
): Promise<ConfirmFlowResult> {
  requireMemberActor(access);
  if (!isOAuthStateShape(input?.state)) throw appError("NOT_FOUND", CONFIRMATION_NOT_FOUND);
  const stateHash = await hashToken(input.state);
  const row = await ctx.sys.db
    .query("githubOAuthStates")
    .withIndex("by_state_hash", (q) => q.eq("stateHash", stateHash))
    .first();
  const now = Date.now();
  if (
    row === null ||
    row.consumedAt !== undefined ||
    row.callbackCompletedAt === undefined ||
    row.expiresAt <= now
  ) {
    throw appError("NOT_FOUND", CONFIRMATION_NOT_FOUND);
  }
  if (
    row.userId !== access.member.userId ||
    row.workspaceId !== access.workspaceId ||
    row.memberId !== access.member.id
  ) {
    throw appError("FORBIDDEN", "This GitHub confirmation belongs to another session", {
      reason: "state_mismatch",
    });
  }
  const pending = row.pendingResult;
  if (!isRecord(pending)) throw appError("INTERNAL", "The stored GitHub result is missing");

  let result: ConfirmFlowResult;
  if (row.kind === "manifest") {
    requireOwner(access);
    requireManifestOperator(access);
    await requireNoAppConfig(ctx);
    const slug = text(pending, "slug");
    await ctx.sys.db.insert("githubAppConfig", {
      singletonKey: "default",
      appId: text(pending, "appId"),
      slug,
      htmlUrl: text(pending, "htmlUrl"),
      clientId: text(pending, "clientId"),
      encryptedPem: text(pending, "encryptedPem"),
      encryptedWebhookSecret: text(pending, "encryptedWebhookSecret"),
      encryptedClientSecret: text(pending, "encryptedClientSecret"),
      createdByUserId: row.userId,
      createdAt: now,
      updatedAt: now,
    });
    result = { kind: "manifest", slug };
  } else if (row.kind === "install") {
    requireOwner(access);
    result = await commitInstallation(ctx, access, pending, now);
  } else {
    const login = text(pending, "login");
    await ctx.sys.upsertExternalIdentity({
      externalUserId: text(pending, "externalUserId"),
      login,
    });
    result = { kind: "user_oauth", login };
  }
  await ctx.sys.db.patch(row._id, { consumedAt: now, pendingResult: undefined });
  return result;
}

/**
 * Binds the verified installation to the workspace. One GitHub installation belongs to one
 * workspace on the whole deployment (a `removed` row frees it), and a workspace may hold several,
 * one per GitHub account: re-running the install on one it holds is an update, a different one is
 * added beside it. Every confirmation schedules that installation's repository sync and gives the
 * default rules to each team that never had any, so connecting is the whole setup.
 */
async function commitInstallation(
  ctx: GitHubWriteCtx,
  access: Access,
  pending: Record<string, unknown>,
  now: number,
): Promise<ConfirmFlowResult> {
  const installationId = text(pending, "installationId");
  const accountLogin = text(pending, "accountLogin");
  const accountType = text(pending, "accountType");
  if (accountType !== "Organization" && accountType !== "User") {
    throw appError("INTERNAL", "The stored GitHub account type is invalid");
  }
  const bindings = await ctx.sys.githubInstallationBindings(installationId);
  if (bindings.some((b) => b.status !== "removed" && b.workspaceId !== access.workspaceId)) {
    throw appError("CONFLICT", "This GitHub installation is connected to another workspace.", {
      field: "githubInstallation",
    });
  }
  const current = (await liveInstallations(ctx.db, access.workspaceId)).find(
    (row) => row.installationId === installationId,
  );
  let logicalId: string;
  if (current === undefined) {
    logicalId = newLogicalId();
    await ctx.db.insert("githubInstallations", {
      id: logicalId,
      workspaceId: access.workspaceId,
      provider: "github",
      installationId,
      accountLogin,
      accountType,
      status: "active",
      installedByMemberId: access.member.id,
      createdAt: now,
      updatedAt: now,
    });
  } else {
    logicalId = current.id;
    await ctx.db.patch(current._id, {
      accountLogin,
      accountType,
      status: "active",
      statusMessage: undefined,
      updatedAt: now,
    });
  }
  const teams = await ctx.db
    .query("teams")
    .withIndex("by_ws_key", (q) => q.eq("workspaceId", access.workspaceId))
    .collect();
  for (const team of teams) {
    if (team.archivedAt !== undefined) continue;
    await ensureDefaultRules(ctx.db, {
      workspaceId: access.workspaceId,
      teamId: team.id,
      actor: access.actor,
    });
  }
  await ctx.scheduler.runAfter(0, internal.githubActions.syncInstallationRepos, {
    installationLogicalId: logicalId,
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "github.installation_connected",
    ...auditActorOf(access),
    target: { kind: "github_installation", id: logicalId },
    outcome: "success",
    metadata: { installationId },
  });
  return { kind: "install", installationId, accountLogin };
}

/**
 * Owner only: the workspace stops using one installation, named by its GitHub id. The id may be left
 * out only when the workspace holds a single one (what older clients send). The row becomes `removed` (which frees
 * the GitHub installation for another workspace), its cached repositories are dropped and its
 * repository links archived. Nothing is uninstalled on GitHub: that is the owner's act there.
 */
export async function disconnectInstallation(
  ctx: GitHubWriteCtx,
  access: Access,
  input: { installationId?: string },
): Promise<null> {
  requireMemberActor(access);
  requireOwner(access);
  const live = await liveInstallations(ctx.db, access.workspaceId);
  if (input.installationId === undefined && live.length > 1) {
    throw appError("VALIDATION", "Name the GitHub installation to disconnect", {
      field: "installationId",
    });
  }
  const current =
    input.installationId === undefined
      ? live[0]
      : live.find((row) => row.installationId === input.installationId);
  if (current === undefined) throw appError("NOT_FOUND", "No GitHub installation to disconnect");
  const now = Date.now();
  await ctx.db.patch(current._id, {
    status: "removed",
    statusMessage: undefined,
    updatedAt: now,
    archivedAt: now,
  });
  const cached = await ctx.sys.db
    .query("installationRepos")
    .withIndex("by_ws_installation", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("installationLogicalId", current.id),
    )
    .collect();
  for (const repo of cached) await ctx.sys.db.delete(repo._id);
  const links = await ctx.db
    .query("repoLinks")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId))
    .collect();
  let archivedLinks = 0;
  for (const link of links) {
    if (link.installationLogicalId === current.id && link.archivedAt === undefined) {
      await ctx.db.patch(link._id, { archivedAt: now, updatedAt: now });
      archivedLinks += 1;
    }
  }
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "github.installation_disconnected",
    ...auditActorOf(access),
    target: { kind: "github_installation", id: current.id },
    outcome: "success",
    metadata: { installationId: current.installationId, count: archivedLinks },
  });
  return null;
}

/** Any active member: unlinks their own GitHub account (archives their row, and only theirs). */
export async function disconnectExternalIdentity(
  ctx: GitHubWriteCtx,
  access: Access,
  _input: unknown,
): Promise<{ disconnected: boolean }> {
  requireMemberActor(access);
  return { disconnected: await ctx.sys.archiveOwnExternalIdentity() };
}
