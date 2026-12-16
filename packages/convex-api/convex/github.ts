import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/github";
import * as repos from "./model/githubRepos";

// Every public GitHub function is guarded: a signed-in active member of the workspace, never an
// agent (governance) and never an addition to `PUBLIC_ALLOWLIST`. The HTTP callbacks and the
// webhook live in `lib/githubRoutes.ts`; the secrets never leave `githubInternal.ts`.

/** Where GitHub stands for this workspace: the App's source, the manifest gate and the installation. Never a secret. */
export const getSetupStatus = guardedQuery({
  args: {},
  handler: (ctx, args) => model.getSetupStatus(ctx, ctx.access, args),
});

/** Owner and operator only: the GitHub page and manifest that create the App. */
export const startManifestSetup = guardedMutation({
  args: {
    returnPath: v.string(),
    orgLogin: v.optional(v.string()),
    isPublic: v.optional(v.boolean()),
  },
  handler: (ctx, args) => model.startManifestSetup(ctx, ctx.access, args),
});

/** Owner only: the GitHub page that installs the App. */
export const startInstallation = guardedMutation({
  args: { returnPath: v.string() },
  handler: (ctx, args) => model.startInstallation(ctx, ctx.access, args),
});

/** Any member: the GitHub page that proves which GitHub account is theirs. */
export const startUserOAuth = guardedMutation({
  args: { returnPath: v.string() },
  handler: (ctx, args) => model.startUserOAuth(ctx, ctx.access, args),
});

/** The second step of every flow: commits what the callback verified, for the user it was minted for. */
export const confirmFlow = guardedMutation({
  args: { state: v.string() },
  handler: (ctx, args) => model.confirmFlow(ctx, ctx.access, args),
});

export const disconnectInstallation = guardedMutation({
  args: {},
  handler: (ctx, args) => model.disconnectInstallation(ctx, ctx.access, args),
});

export const disconnectExternalIdentity = guardedMutation({
  args: {},
  handler: (ctx, args) => model.disconnectExternalIdentity(ctx, ctx.access, args),
});

export const refreshInstallationRepos = guardedMutation({
  args: {},
  handler: (ctx, args) => repos.refreshInstallationRepos(ctx, ctx.access, args),
});

/** The repositories the installation can reach (a cache read, no GitHub call). Owner, admin or lead. */
export const listAvailableRepos = guardedQuery({
  args: {},
  handler: (ctx, args) => repos.listAvailableRepos(ctx, ctx.access, args),
});

export const linkRepo = guardedMutation({
  args: { teamId: v.string(), repoExternalId: v.string() },
  handler: (ctx, args) => repos.linkRepo(ctx, ctx.access, args),
});

export const unlinkRepo = guardedMutation({
  args: { repoLinkId: v.string() },
  handler: (ctx, args) => repos.unlinkRepo(ctx, ctx.access, args),
});

export const listRepoLinks = guardedQuery({
  args: { teamId: v.string() },
  handler: (ctx, args) => repos.listRepoLinks(ctx, ctx.access, args),
});
