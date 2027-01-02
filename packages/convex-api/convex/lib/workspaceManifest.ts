import type { PaginationOptions, PaginationResult } from "convex/server";
import type { Doc, TableNames } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";
import { countExclusiveTokens, countWorkspaceBuckets } from "./workspaceShared";

// See docs/features/data-export-and-deletion.md.

export type ExportMode = "all" | "teamScopes" | "ofExportedRoot" | "none";

export type WorkspaceRows = {
  take(limit: number): Promise<Doc<TableNames>[]>;
  paginate(options: PaginationOptions): Promise<PaginationResult<Doc<TableNames>>>;
};

export type TableRule =
  | {
      kind: "indexed";
      rows: (db: DatabaseReader, workspaceId: string) => WorkspaceRows;
      exported: ExportMode;
    }
  | {
      kind: "child";
      rows: (db: DatabaseReader, workspaceId: string) => WorkspaceRows;
      exported: ExportMode;
    }
  | {
      kind: "workspaceRow";
      rows: (db: DatabaseReader, workspaceId: string) => WorkspaceRows;
      exported: ExportMode;
    }
  | {
      kind: "shared";
      count: (db: DatabaseReader, workspaceId: string) => Promise<number>;
      exported: "none";
    }
  | { kind: "kept"; because: "deploymentWide"; exported: "none" }
  | {
      kind: "kept";
      because: "securityLog";
      rows: (db: DatabaseReader, workspaceId: string) => WorkspaceRows;
      exported: ExportMode;
    };

const indexed = (
  exported: ExportMode,
  rows: (db: DatabaseReader, workspaceId: string) => WorkspaceRows,
) => ({ kind: "indexed", rows, exported }) as const;
const child = (
  exported: ExportMode,
  rows: (db: DatabaseReader, workspaceId: string) => WorkspaceRows,
) => ({ kind: "child", rows, exported }) as const;
const shared = (count: (db: DatabaseReader, workspaceId: string) => Promise<number>) =>
  ({ kind: "shared", count, exported: "none" }) as const;
const deploymentWide = { kind: "kept", because: "deploymentWide", exported: "none" } as const;

export const WORKSPACE_MANIFEST = {
  workspaces: {
    kind: "workspaceRow",
    exported: "all",
    rows: (db: DatabaseReader, ws: string) =>
      db.query("workspaces").withIndex("by_logical_id", (q) => q.eq("id", ws)),
  },

  docs: indexed("teamScopes", (db, ws) =>
    db.query("docs").withIndex("by_ws_number", (q) => q.eq("workspaceId", ws)),
  ),
  docRevisions: child("ofExportedRoot", (db, ws) =>
    db.query("docRevisions").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),
  docRevisionBodies: child("ofExportedRoot", (db, ws) =>
    db.query("docRevisionBodies").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),
  issues: indexed("teamScopes", (db, ws) =>
    db.query("issues").withIndex("by_ws_number", (q) => q.eq("workspaceId", ws)),
  ),
  bodies: child("ofExportedRoot", (db, ws) =>
    db.query("bodies").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),
  comments: child("ofExportedRoot", (db, ws) =>
    db.query("comments").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),
  changesets: indexed("none", (db, ws) =>
    db.query("changesets").withIndex("by_ws_owner_status", (q) => q.eq("workspaceId", ws)),
  ),
  docPublishUndos: indexed("none", (db, ws) =>
    db.query("docPublishUndos").withIndex("by_ws_doc", (q) => q.eq("workspaceId", ws)),
  ),
  docDraftVersions: child("none", (db, ws) =>
    db.query("docDraftVersions").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),
  docDraftVersionBodies: child("none", (db, ws) =>
    db.query("docDraftVersionBodies").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),
  attachments: indexed("ofExportedRoot", (db, ws) =>
    db.query("attachments").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),

  changesetOps: indexed("none", (db, ws) =>
    db.query("changesetOps").withIndex("by_ws_target", (q) => q.eq("workspaceId", ws)),
  ),
  docLinks: indexed("ofExportedRoot", (db, ws) =>
    db.query("docLinks").withIndex("by_ws_target", (q) => q.eq("workspaceId", ws)),
  ),
  docGrants: indexed("teamScopes", (db, ws) =>
    db.query("docGrants").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  docFolders: indexed("teamScopes", (db, ws) =>
    db.query("docFolders").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  views: indexed("teamScopes", (db, ws) =>
    db.query("views").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  notes: indexed("none", (db, ws) =>
    db.query("notes").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  noteBodies: indexed("none", (db, ws) =>
    db.query("noteBodies").withIndex("by_note", (q) => q.eq("workspaceId", ws)),
  ),
  memberPrefs: indexed("none", (db, ws) =>
    db.query("memberPrefs").withIndex("by_ws_member", (q) => q.eq("workspaceId", ws)),
  ),
  notifications: indexed("none", (db, ws) =>
    db.query("notifications").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  labels: indexed("teamScopes", (db, ws) =>
    db.query("labels").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  projects: indexed("teamScopes", (db, ws) =>
    db.query("projects").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  sprints: indexed("teamScopes", (db, ws) =>
    db.query("sprints").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  statuses: indexed("teamScopes", (db, ws) =>
    db.query("statuses").withIndex("by_ws_team", (q) => q.eq("workspaceId", ws)),
  ),
  issueLeases: indexed("teamScopes", (db, ws) =>
    db.query("issueLeases").withIndex("by_issue", (q) => q.eq("workspaceId", ws)),
  ),
  issueDocLinks: indexed("none", (db, ws) =>
    db.query("issueDocLinks").withIndex("by_ws_issue", (q) => q.eq("workspaceId", ws)),
  ),
  ruleEvaluationState: indexed("none", (db, ws) =>
    db.query("ruleEvaluationState").withIndex("by_ws_issue", (q) => q.eq("workspaceId", ws)),
  ),
  automationRules: indexed("all", (db, ws) =>
    db.query("automationRules").withIndex("by_ws_team", (q) => q.eq("workspaceId", ws)),
  ),
  pullRequestLinks: indexed("ofExportedRoot", (db, ws) =>
    db.query("pullRequestLinks").withIndex("by_ws_repo_number", (q) => q.eq("workspaceId", ws)),
  ),
  pullRequestSyncCursors: indexed("none", (db, ws) =>
    db
      .query("pullRequestSyncCursors")
      .withIndex("by_ws_repo_number", (q) => q.eq("workspaceId", ws)),
  ),
  repoLinks: indexed("all", (db, ws) =>
    db.query("repoLinks").withIndex("by_ws_team", (q) => q.eq("workspaceId", ws)),
  ),
  installationRepos: indexed("none", (db, ws) =>
    db.query("installationRepos").withIndex("by_ws_installation", (q) => q.eq("workspaceId", ws)),
  ),
  externalIdentities: indexed("all", (db, ws) =>
    db.query("externalIdentities").withIndex("by_ws_member", (q) => q.eq("workspaceId", ws)),
  ),
  workspaceExportFiles: indexed("none", (db, ws) =>
    db.query("workspaceExportFiles").withIndex("by_ws_export", (q) => q.eq("workspaceId", ws)),
  ),
  accountExportFiles: indexed("none", (db, ws) =>
    db.query("accountExportFiles").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),
  agentKeys: indexed("all", (db, ws) =>
    db.query("agentKeys").withIndex("by_ws_agent", (q) => q.eq("workspaceId", ws)),
  ),
  agents: indexed("all", (db, ws) =>
    db.query("agents").withIndex("by_ws_member", (q) => q.eq("workspaceId", ws)),
  ),
  githubOAuthStates: indexed("none", (db, ws) =>
    db.query("githubOAuthStates").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)),
  ),
  githubInstallations: indexed("all", (db, ws) =>
    db.query("githubInstallations").withIndex("by_ws", (q) => q.eq("workspaceId", ws)),
  ),
  importedIssues: indexed("all", (db, ws) =>
    db.query("importedIssues").withIndex("by_ws_team_person", (q) => q.eq("workspaceId", ws)),
  ),
  // Keep it out of the export: docs/features/data-export-and-deletion.md
  importedPeople: indexed("none", (db, ws) =>
    db.query("importedPeople").withIndex("by_ws_source_external", (q) => q.eq("workspaceId", ws)),
  ),
  linearImportMap: indexed("none", (db, ws) =>
    db.query("linearImportMap").withIndex("by_ws_kind_linear", (q) => q.eq("workspaceId", ws)),
  ),
  invitations: indexed("all", (db, ws) =>
    db.query("invitations").withIndex("by_ws_email", (q) => q.eq("workspaceId", ws)),
  ),
  teamJoinRequests: indexed("all", (db, ws) =>
    db.query("teamJoinRequests").withIndex("by_ws_team_status", (q) => q.eq("workspaceId", ws)),
  ),
  teamMembers: indexed("all", (db, ws) =>
    db.query("teamMembers").withIndex("by_ws_team_member", (q) => q.eq("workspaceId", ws)),
  ),
  teams: indexed("all", (db, ws) =>
    db.query("teams").withIndex("by_ws_key", (q) => q.eq("workspaceId", ws)),
  ),
  members: indexed("all", (db, ws) =>
    db.query("members").withIndex("by_ws_user", (q) => q.eq("workspaceId", ws)),
  ),
  issueCounters: indexed("none", (db, ws) =>
    db.query("issueCounters").withIndex("by_ws", (q) => q.eq("workspaceId", ws)),
  ),
  docCounters: indexed("none", (db, ws) =>
    db.query("docCounters").withIndex("by_ws", (q) => q.eq("workspaceId", ws)),
  ),
  operations: indexed("none", (db, ws) =>
    db.query("operations").withIndex("by_ws_scope_seq", (q) => q.eq("workspaceId", ws)),
  ),
  scopeSequences: indexed("none", (db, ws) =>
    db.query("scopeSequences").withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws)),
  ),
  workspaceQuotas: indexed("all", (db, ws) =>
    db.query("workspaceQuotas").withIndex("by_ws", (q) => q.eq("workspaceId", ws)),
  ),
  workspaceStorage: indexed("none", (db, ws) =>
    db.query("workspaceStorage").withIndex("by_ws", (q) => q.eq("workspaceId", ws)),
  ),

  rateLimits: shared(countWorkspaceBuckets),
  githubInstallationTokens: shared(countExclusiveTokens),

  auditEvents: {
    kind: "kept",
    because: "securityLog",
    exported: "all",
    rows: (db: DatabaseReader, ws: string) =>
      db.query("auditEvents").withIndex("by_ws_at", (q) => q.eq("workspaceId", ws)),
  },
  githubAppConfig: deploymentWide,
  webhookDeliveryCursors: deploymentWide,
  webhookRedeliveries: deploymentWide,
  externalEvents: deploymentWide,
  signupAllowlist: deploymentWide,
  accountDeletions: deploymentWide,
} satisfies Record<TableNames, TableRule>;

export const MANIFEST_TABLES = Object.keys(WORKSPACE_MANIFEST) as TableNames[];

export const ruleOf = (table: TableNames): TableRule => WORKSPACE_MANIFEST[table];
