/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accountDeletion from "../accountDeletion.js";
import type * as accountExport from "../accountExport.js";
import type * as agentApi from "../agentApi.js";
import type * as agentAuth from "../agentAuth.js";
import type * as agents from "../agents.js";
import type * as attachments from "../attachments.js";
import type * as auditLog from "../auditLog.js";
import type * as auditRetention from "../auditRetention.js";
import type * as auth from "../auth.js";
import type * as authRateLimit from "../authRateLimit.js";
import type * as bodies from "../bodies.js";
import type * as changesets from "../changesets.js";
import type * as comments from "../comments.js";
import type * as crons from "../crons.js";
import type * as docFolders from "../docFolders.js";
import type * as docGrants from "../docGrants.js";
import type * as docs from "../docs.js";
import type * as docsCollab from "../docsCollab.js";
import type * as docsPresence from "../docsPresence.js";
import type * as draftRetention from "../draftRetention.js";
import type * as emailActions from "../emailActions.js";
import type * as github from "../github.js";
import type * as githubActions from "../githubActions.js";
import type * as githubInternal from "../githubInternal.js";
import type * as http from "../http.js";
import type * as importedPeople from "../importedPeople.js";
import type * as importedPeopleRetention from "../importedPeopleRetention.js";
import type * as invitations from "../invitations.js";
import type * as issues from "../issues.js";
import type * as joinRequests from "../joinRequests.js";
import type * as labels from "../labels.js";
import type * as leases from "../leases.js";
import type * as lib_accountState from "../lib/accountState.js";
import type * as lib_adminKitConfig from "../lib/adminKitConfig.js";
import type * as lib_adminKitRoutes from "../lib/adminKitRoutes.js";
import type * as lib_agentDirectory from "../lib/agentDirectory.js";
import type * as lib_agentGuard from "../lib/agentGuard.js";
import type * as lib_agentRoutes from "../lib/agentRoutes.js";
import type * as lib_agentTransport from "../lib/agentTransport.js";
import type * as lib_attachmentFiles from "../lib/attachmentFiles.js";
import type * as lib_attachmentGc from "../lib/attachmentGc.js";
import type * as lib_auditLog from "../lib/auditLog.js";
import type * as lib_authEmail from "../lib/authEmail.js";
import type * as lib_authEnv from "../lib/authEnv.js";
import type * as lib_authRateLimit from "../lib/authRateLimit.js";
import type * as lib_batchBudget from "../lib/batchBudget.js";
import type * as lib_convexFileStorage from "../lib/convexFileStorage.js";
import type * as lib_desktopOrigins from "../lib/desktopOrigins.js";
import type * as lib_desktopRoutes from "../lib/desktopRoutes.js";
import type * as lib_docGrants from "../lib/docGrants.js";
import type * as lib_docNames from "../lib/docNames.js";
import type * as lib_docOt from "../lib/docOt.js";
import type * as lib_draftText from "../lib/draftText.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_externalIdentities from "../lib/externalIdentities.js";
import type * as lib_feedAccess from "../lib/feedAccess.js";
import type * as lib_fileRoutes from "../lib/fileRoutes.js";
import type * as lib_fileStorage from "../lib/fileStorage.js";
import type * as lib_functionClasses from "../lib/functionClasses.js";
import type * as lib_githubClient from "../lib/githubClient.js";
import type * as lib_githubCrypto from "../lib/githubCrypto.js";
import type * as lib_githubDefaultRules from "../lib/githubDefaultRules.js";
import type * as lib_githubEnv from "../lib/githubEnv.js";
import type * as lib_githubInstallations from "../lib/githubInstallations.js";
import type * as lib_githubPullRequests from "../lib/githubPullRequests.js";
import type * as lib_githubRoutes from "../lib/githubRoutes.js";
import type * as lib_githubRuntime from "../lib/githubRuntime.js";
import type * as lib_githubSetup from "../lib/githubSetup.js";
import type * as lib_githubSync from "../lib/githubSync.js";
import type * as lib_githubWebhook from "../lib/githubWebhook.js";
import type * as lib_guard from "../lib/guard.js";
import type * as lib_identity from "../lib/identity.js";
import type * as lib_importedPeople from "../lib/importedPeople.js";
import type * as lib_issueDocLinks from "../lib/issueDocLinks.js";
import type * as lib_issueKey from "../lib/issueKey.js";
import type * as lib_metering from "../lib/metering.js";
import type * as lib_noteExcerpt from "../lib/noteExcerpt.js";
import type * as lib_opsRoutes from "../lib/opsRoutes.js";
import type * as lib_personManifest from "../lib/personManifest.js";
import type * as lib_personRedaction from "../lib/personRedaction.js";
import type * as lib_policy from "../lib/policy.js";
import type * as lib_publicAllowlist from "../lib/publicAllowlist.js";
import type * as lib_publishUndo from "../lib/publishUndo.js";
import type * as lib_quotaOverrides from "../lib/quotaOverrides.js";
import type * as lib_r2FileStorage from "../lib/r2FileStorage.js";
import type * as lib_rateLimits from "../lib/rateLimits.js";
import type * as lib_rootKinds from "../lib/rootKinds.js";
import type * as lib_securityLogPlugin from "../lib/securityLogPlugin.js";
import type * as lib_signupGate from "../lib/signupGate.js";
import type * as lib_storagePlans from "../lib/storagePlans.js";
import type * as lib_teamByKey from "../lib/teamByKey.js";
import type * as lib_tokens from "../lib/tokens.js";
import type * as lib_trashPurge from "../lib/trashPurge.js";
import type * as lib_trialQuotas from "../lib/trialQuotas.js";
import type * as lib_twoStepGuardPlugin from "../lib/twoStepGuardPlugin.js";
import type * as lib_usagePolicy from "../lib/usagePolicy.js";
import type * as lib_usernames from "../lib/usernames.js";
import type * as lib_validators from "../lib/validators.js";
import type * as lib_wellKnownRoutes from "../lib/wellKnownRoutes.js";
import type * as lib_workflowStore from "../lib/workflowStore.js";
import type * as lib_workspaceManifest from "../lib/workspaceManifest.js";
import type * as lib_workspacePurge from "../lib/workspacePurge.js";
import type * as lib_workspaceShared from "../lib/workspaceShared.js";
import type * as lib_workspaceState from "../lib/workspaceState.js";
import type * as linearImport from "../linearImport.js";
import type * as memberPrefs from "../memberPrefs.js";
import type * as members from "../members.js";
import type * as meteringCensus from "../meteringCensus.js";
import type * as model_access from "../model/access.js";
import type * as model_agentAttachments from "../model/agentAttachments.js";
import type * as model_agentDocs from "../model/agentDocs.js";
import type * as model_agentImport from "../model/agentImport.js";
import type * as model_agentIssues from "../model/agentIssues.js";
import type * as model_agentTracker from "../model/agentTracker.js";
import type * as model_agents from "../model/agents.js";
import type * as model_attachments from "../model/attachments.js";
import type * as model_auditLog from "../model/auditLog.js";
import type * as model_changesets from "../model/changesets.js";
import type * as model_children from "../model/children.js";
import type * as model_defaultStatuses from "../model/defaultStatuses.js";
import type * as model_docBodies from "../model/docBodies.js";
import type * as model_docFolders from "../model/docFolders.js";
import type * as model_docGrants from "../model/docGrants.js";
import type * as model_docs from "../model/docs.js";
import type * as model_draftVersions from "../model/draftVersions.js";
import type * as model_emailTest from "../model/emailTest.js";
import type * as model_github from "../model/github.js";
import type * as model_githubRepos from "../model/githubRepos.js";
import type * as model_githubRules from "../model/githubRules.js";
import type * as model_invitations from "../model/invitations.js";
import type * as model_issueBatch from "../model/issueBatch.js";
import type * as model_issueBulk from "../model/issueBulk.js";
import type * as model_issueTrash from "../model/issueTrash.js";
import type * as model_issues from "../model/issues.js";
import type * as model_joinRequests from "../model/joinRequests.js";
import type * as model_labels from "../model/labels.js";
import type * as model_leases from "../model/leases.js";
import type * as model_linearImport from "../model/linearImport.js";
import type * as model_memberPrefs from "../model/memberPrefs.js";
import type * as model_members from "../model/members.js";
import type * as model_moveIssue from "../model/moveIssue.js";
import type * as model_notes from "../model/notes.js";
import type * as model_notifications from "../model/notifications.js";
import type * as model_projects from "../model/projects.js";
import type * as model_shared from "../model/shared.js";
import type * as model_sprintRollover from "../model/sprintRollover.js";
import type * as model_sprints from "../model/sprints.js";
import type * as model_statuses from "../model/statuses.js";
import type * as model_sync from "../model/sync.js";
import type * as model_teams from "../model/teams.js";
import type * as model_validation from "../model/validation.js";
import type * as model_views from "../model/views.js";
import type * as model_workflow from "../model/workflow.js";
import type * as model_workspaces from "../model/workspaces.js";
import type * as notes from "../notes.js";
import type * as notifications from "../notifications.js";
import type * as opsApi from "../opsApi.js";
import type * as projects from "../projects.js";
import type * as signupAllowlist from "../signupAllowlist.js";
import type * as sprints from "../sprints.js";
import type * as statuses from "../statuses.js";
import type * as sync from "../sync.js";
import type * as teamRosterMigration from "../teamRosterMigration.js";
import type * as teams from "../teams.js";
import type * as trashRetention from "../trashRetention.js";
import type * as usernameBackfill from "../usernameBackfill.js";
import type * as views from "../views.js";
import type * as workspaceDeletion from "../workspaceDeletion.js";
import type * as workspaceExport from "../workspaceExport.js";
import type * as workspaceQuotas from "../workspaceQuotas.js";
import type * as workspaceStorage from "../workspaceStorage.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accountDeletion: typeof accountDeletion;
  accountExport: typeof accountExport;
  agentApi: typeof agentApi;
  agentAuth: typeof agentAuth;
  agents: typeof agents;
  attachments: typeof attachments;
  auditLog: typeof auditLog;
  auditRetention: typeof auditRetention;
  auth: typeof auth;
  authRateLimit: typeof authRateLimit;
  bodies: typeof bodies;
  changesets: typeof changesets;
  comments: typeof comments;
  crons: typeof crons;
  docFolders: typeof docFolders;
  docGrants: typeof docGrants;
  docs: typeof docs;
  docsCollab: typeof docsCollab;
  docsPresence: typeof docsPresence;
  draftRetention: typeof draftRetention;
  emailActions: typeof emailActions;
  github: typeof github;
  githubActions: typeof githubActions;
  githubInternal: typeof githubInternal;
  http: typeof http;
  importedPeople: typeof importedPeople;
  importedPeopleRetention: typeof importedPeopleRetention;
  invitations: typeof invitations;
  issues: typeof issues;
  joinRequests: typeof joinRequests;
  labels: typeof labels;
  leases: typeof leases;
  "lib/accountState": typeof lib_accountState;
  "lib/adminKitConfig": typeof lib_adminKitConfig;
  "lib/adminKitRoutes": typeof lib_adminKitRoutes;
  "lib/agentDirectory": typeof lib_agentDirectory;
  "lib/agentGuard": typeof lib_agentGuard;
  "lib/agentRoutes": typeof lib_agentRoutes;
  "lib/agentTransport": typeof lib_agentTransport;
  "lib/attachmentFiles": typeof lib_attachmentFiles;
  "lib/attachmentGc": typeof lib_attachmentGc;
  "lib/auditLog": typeof lib_auditLog;
  "lib/authEmail": typeof lib_authEmail;
  "lib/authEnv": typeof lib_authEnv;
  "lib/authRateLimit": typeof lib_authRateLimit;
  "lib/batchBudget": typeof lib_batchBudget;
  "lib/convexFileStorage": typeof lib_convexFileStorage;
  "lib/desktopOrigins": typeof lib_desktopOrigins;
  "lib/desktopRoutes": typeof lib_desktopRoutes;
  "lib/docGrants": typeof lib_docGrants;
  "lib/docNames": typeof lib_docNames;
  "lib/docOt": typeof lib_docOt;
  "lib/draftText": typeof lib_draftText;
  "lib/email": typeof lib_email;
  "lib/errors": typeof lib_errors;
  "lib/externalIdentities": typeof lib_externalIdentities;
  "lib/feedAccess": typeof lib_feedAccess;
  "lib/fileRoutes": typeof lib_fileRoutes;
  "lib/fileStorage": typeof lib_fileStorage;
  "lib/functionClasses": typeof lib_functionClasses;
  "lib/githubClient": typeof lib_githubClient;
  "lib/githubCrypto": typeof lib_githubCrypto;
  "lib/githubDefaultRules": typeof lib_githubDefaultRules;
  "lib/githubEnv": typeof lib_githubEnv;
  "lib/githubInstallations": typeof lib_githubInstallations;
  "lib/githubPullRequests": typeof lib_githubPullRequests;
  "lib/githubRoutes": typeof lib_githubRoutes;
  "lib/githubRuntime": typeof lib_githubRuntime;
  "lib/githubSetup": typeof lib_githubSetup;
  "lib/githubSync": typeof lib_githubSync;
  "lib/githubWebhook": typeof lib_githubWebhook;
  "lib/guard": typeof lib_guard;
  "lib/identity": typeof lib_identity;
  "lib/importedPeople": typeof lib_importedPeople;
  "lib/issueDocLinks": typeof lib_issueDocLinks;
  "lib/issueKey": typeof lib_issueKey;
  "lib/metering": typeof lib_metering;
  "lib/noteExcerpt": typeof lib_noteExcerpt;
  "lib/opsRoutes": typeof lib_opsRoutes;
  "lib/personManifest": typeof lib_personManifest;
  "lib/personRedaction": typeof lib_personRedaction;
  "lib/policy": typeof lib_policy;
  "lib/publicAllowlist": typeof lib_publicAllowlist;
  "lib/publishUndo": typeof lib_publishUndo;
  "lib/quotaOverrides": typeof lib_quotaOverrides;
  "lib/r2FileStorage": typeof lib_r2FileStorage;
  "lib/rateLimits": typeof lib_rateLimits;
  "lib/rootKinds": typeof lib_rootKinds;
  "lib/securityLogPlugin": typeof lib_securityLogPlugin;
  "lib/signupGate": typeof lib_signupGate;
  "lib/storagePlans": typeof lib_storagePlans;
  "lib/teamByKey": typeof lib_teamByKey;
  "lib/tokens": typeof lib_tokens;
  "lib/trashPurge": typeof lib_trashPurge;
  "lib/trialQuotas": typeof lib_trialQuotas;
  "lib/twoStepGuardPlugin": typeof lib_twoStepGuardPlugin;
  "lib/usagePolicy": typeof lib_usagePolicy;
  "lib/usernames": typeof lib_usernames;
  "lib/validators": typeof lib_validators;
  "lib/wellKnownRoutes": typeof lib_wellKnownRoutes;
  "lib/workflowStore": typeof lib_workflowStore;
  "lib/workspaceManifest": typeof lib_workspaceManifest;
  "lib/workspacePurge": typeof lib_workspacePurge;
  "lib/workspaceShared": typeof lib_workspaceShared;
  "lib/workspaceState": typeof lib_workspaceState;
  linearImport: typeof linearImport;
  memberPrefs: typeof memberPrefs;
  members: typeof members;
  meteringCensus: typeof meteringCensus;
  "model/access": typeof model_access;
  "model/agentAttachments": typeof model_agentAttachments;
  "model/agentDocs": typeof model_agentDocs;
  "model/agentImport": typeof model_agentImport;
  "model/agentIssues": typeof model_agentIssues;
  "model/agentTracker": typeof model_agentTracker;
  "model/agents": typeof model_agents;
  "model/attachments": typeof model_attachments;
  "model/auditLog": typeof model_auditLog;
  "model/changesets": typeof model_changesets;
  "model/children": typeof model_children;
  "model/defaultStatuses": typeof model_defaultStatuses;
  "model/docBodies": typeof model_docBodies;
  "model/docFolders": typeof model_docFolders;
  "model/docGrants": typeof model_docGrants;
  "model/docs": typeof model_docs;
  "model/draftVersions": typeof model_draftVersions;
  "model/emailTest": typeof model_emailTest;
  "model/github": typeof model_github;
  "model/githubRepos": typeof model_githubRepos;
  "model/githubRules": typeof model_githubRules;
  "model/invitations": typeof model_invitations;
  "model/issueBatch": typeof model_issueBatch;
  "model/issueBulk": typeof model_issueBulk;
  "model/issueTrash": typeof model_issueTrash;
  "model/issues": typeof model_issues;
  "model/joinRequests": typeof model_joinRequests;
  "model/labels": typeof model_labels;
  "model/leases": typeof model_leases;
  "model/linearImport": typeof model_linearImport;
  "model/memberPrefs": typeof model_memberPrefs;
  "model/members": typeof model_members;
  "model/moveIssue": typeof model_moveIssue;
  "model/notes": typeof model_notes;
  "model/notifications": typeof model_notifications;
  "model/projects": typeof model_projects;
  "model/shared": typeof model_shared;
  "model/sprintRollover": typeof model_sprintRollover;
  "model/sprints": typeof model_sprints;
  "model/statuses": typeof model_statuses;
  "model/sync": typeof model_sync;
  "model/teams": typeof model_teams;
  "model/validation": typeof model_validation;
  "model/views": typeof model_views;
  "model/workflow": typeof model_workflow;
  "model/workspaces": typeof model_workspaces;
  notes: typeof notes;
  notifications: typeof notifications;
  opsApi: typeof opsApi;
  projects: typeof projects;
  signupAllowlist: typeof signupAllowlist;
  sprints: typeof sprints;
  statuses: typeof statuses;
  sync: typeof sync;
  teamRosterMigration: typeof teamRosterMigration;
  teams: typeof teams;
  trashRetention: typeof trashRetention;
  usernameBackfill: typeof usernameBackfill;
  views: typeof views;
  workspaceDeletion: typeof workspaceDeletion;
  workspaceExport: typeof workspaceExport;
  workspaceQuotas: typeof workspaceQuotas;
  workspaceStorage: typeof workspaceStorage;
  workspaces: typeof workspaces;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
  prosemirrorSync: import("@convex-dev/prosemirror-sync/_generated/component.js").ComponentApi<"prosemirrorSync">;
  presence: import("@convex-dev/presence/_generated/component.js").ComponentApi<"presence">;
  adminKit: import("niway-admin-kit-convex/_generated/component.js").ComponentApi<"adminKit">;
};
