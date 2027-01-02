import { newLogicalId } from "@rumik/domain/scope";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { Presence } from "@convex-dev/presence";
import { vi } from "vitest";
import { components, internal } from "../convex/_generated/api";
import type { Doc, TableNames } from "../convex/_generated/dataModel";
import { componentDocId, presenceRoomId } from "../convex/lib/docOt";
import schema from "../convex/schema";
import { newTest, type TestConvex } from "./helpers";

export const TABLES = Object.keys(schema.tables) as TableNames[];

export const DEPLOYMENT_TABLES: TableNames[] = [
  "githubAppConfig",
  "webhookDeliveryCursors",
  "webhookRedeliveries",
  "externalEvents",
  "signupAllowlist",
  "accountDeletions",
];

const presence = new Presence(components.presence);

export function newDeletionTest(): TestConvex {
  const t = newTest();
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  return t;
}

export type FilledWorkspace = Awaited<ReturnType<typeof fillWorkspace>>;

const FAR = 20 * 24 * 60 * 60_000;

export async function fillWorkspace(
  t: TestConvex,
  { slug, installationId = `inst-${slug}` }: { slug: string; installationId?: string },
) {
  const ids = {
    workspaceId: newLogicalId(),
    member: newLogicalId(),
    member2: newLogicalId(),
    team: newLogicalId(),
    status: newLogicalId(),
    doc: newLogicalId(),
    privateDoc: newLogicalId(),
    issue: newLogicalId(),
    changeset: newLogicalId(),
    changesetOp: newLogicalId(),
    docVersion: newLogicalId(),
    agent: newLogicalId(),
    agentKey: newLogicalId(),
    note: newLogicalId(),
    revision: newLogicalId(),
    installation: newLogicalId(),
    attachment: newLogicalId(),
  };
  const ws = ids.workspaceId;
  const now = Date.now();
  const system = { kind: "system" as const, id: "system" };
  const by = { kind: "member" as const, id: ids.member };
  const rows = (id: string, scopeKey: string) => ({
    id,
    workspaceId: ws,
    scopeKey,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: system,
  });
  const teamScope = `team:${ids.team}`;
  const userScope = `user:${ids.member}`;
  const content = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] });
  const email = `owner@${slug}.example`;

  const stored = await t.run(async (ctx) => {
    const db = ctx.db;
    await db.insert("workspaces", {
      ...rows(ws, "ws"),
      name: `Invented ${slug}`,
      slug,
      issuePrefix: "INV",
      previousPrefixes: [],
      timezone: "UTC",
    });
    await db.insert("members", {
      ...rows(ids.member, "ws"),
      userId: `test|${email}`,
      email,
      role: "owner",
      status: "active",
      accessVersion: 1,
      displayName: "Owner",
    });
    await db.insert("members", {
      ...rows(ids.member2, "ws"),
      userId: `test|second@${slug}.example`,
      email: `second@${slug}.example`,
      role: "member",
      status: "active",
      accessVersion: 1,
      displayName: "Second",
    });
    await db.insert("teams", { ...rows(ids.team, "ws"), name: "Team", key: "TEA" });
    await db.insert("teamMembers", {
      ...rows(newLogicalId(), "ws"),
      teamId: ids.team,
      memberId: ids.member,
      role: "lead",
    });
    await db.insert("teamJoinRequests", {
      id: newLogicalId(),
      workspaceId: ws,
      teamId: ids.team,
      memberId: ids.member2,
      status: "pending",
      createdAt: now,
    });
    await db.insert("invitations", {
      id: newLogicalId(),
      workspaceId: ws,
      email: `invited@${slug}.example`,
      role: "member",
      teamIds: [ids.team],
      tokenHash: `invitation-hash-${slug}`,
      invitedBy: ids.member,
      expiresAt: now + FAR,
      createdAt: now,
    });
    await db.insert("issueCounters", { workspaceId: ws, next: 2 });
    await db.insert("docCounters", { workspaceId: ws, next: 3 });
    await db.insert("scopeSequences", { workspaceId: ws, scopeKey: "ws", lastSeq: 1 });
    await db.insert("linearImportMap", {
      workspaceId: ws,
      kind: "issue",
      linearId: "lin-1",
      rumikId: ids.issue,
      createdAt: now,
    });
    await db.insert("statuses", {
      ...rows(ids.status, teamScope),
      teamId: ids.team,
      name: "Todo",
      category: "unstarted",
      position: 1,
    });
    await db.insert("labels", { ...rows(newLogicalId(), teamScope), name: "bug", color: "#000" });
    await db.insert("labels", {
      ...rows(newLogicalId(), userScope),
      name: `private-label-${slug}`,
      color: "#000",
    });
    await db.insert("projects", {
      ...rows(newLogicalId(), teamScope),
      name: "Project",
      state: "planned",
    });
    await db.insert("sprints", {
      ...rows(newLogicalId(), teamScope),
      teamId: ids.team,
      number: 1,
      startsOn: "2027-01-01",
      endsOn: "2027-01-14",
    });
    await db.insert("issues", {
      ...rows(ids.issue, teamScope),
      number: 1,
      teamId: ids.team,
      title: `Issue of ${slug}`,
      statusId: ids.status,
      priority: 0,
      labelIds: [],
      docIds: [ids.doc],
      sortKey: "a0",
    });
    await db.insert("docFolders", {
      ...rows(newLogicalId(), teamScope),
      name: "Folder",
      nameLower: "folder",
      sortKey: "a0",
    });

    const materializeJobId = await ctx.scheduler.runAfter(FAR, internal.docsCollab.materializeOt, {
      docId: ids.doc,
      otEpoch: 1,
    });
    const doc = (id: string, number: number, scope: string, title: string) => ({
      ...rows(id, scope),
      number,
      title,
      slug: title.toLowerCase().replaceAll(" ", "-"),
      status: "draft" as const,
      ownerMemberId: ids.member,
      tags: [],
    });
    await db.insert("docs", {
      ...doc(ids.doc, 1, teamScope, `Doc of ${slug}`),
      otEpoch: 1,
      otSession: {
        epoch: 1,
        baseBodyRev: 1,
        activeUntil: now + FAR,
        materializedVersion: 1,
        lastEditorId: ids.member,
        materializeJobId,
      },
    });
    await db.insert("docs", {
      ...doc(ids.privateDoc, 2, userScope, `Private doc of ${slug}`),
      otEpoch: 0,
    });
    for (const [rootKind, rootId] of [
      ["doc", ids.doc],
      ["doc", ids.privateDoc],
      ["issue", ids.issue],
    ] as const) {
      await db.insert("bodies", {
        id: rootId,
        workspaceId: ws,
        rootKind,
        rootId,
        rev: 1,
        headRev: 1,
        schemaVersion: 1,
        contentJson: content,
        updatedAt: now,
        updatedBy: by,
      });
      await db.insert("comments", {
        id: newLogicalId(),
        workspaceId: ws,
        rootKind,
        rootId,
        body: `comment on ${rootKind} of ${slug}`,
        author: by,
        createdAt: now,
      });
    }
    await db.insert("docRevisions", {
      id: ids.revision,
      workspaceId: ws,
      rootKind: "doc",
      rootId: ids.doc,
      epoch: 1,
      rev: 1,
      bodyRev: 1,
      contentHash: "content",
      author: by,
      source: "save",
      createdAt: now,
    });
    await db.insert("docRevisionBodies", {
      id: ids.revision,
      workspaceId: ws,
      rootKind: "doc",
      rootId: ids.doc,
      revisionId: ids.revision,
      contentJson: content,
    });
    await db.insert("changesets", {
      ...rows(ids.changeset, userScope),
      ownerMemberId: ids.member,
      name: "Draft",
      status: "open",
      source: "app",
      opCount: 1,
    });
    await db.insert("changesetOps", {
      id: ids.changesetOp,
      workspaceId: ws,
      scopeKey: userScope,
      changesetId: ids.changeset,
      seq: 1,
      opType: "update",
      targetKind: "doc",
      targetId: ids.doc,
      targetScopeKey: teamScope,
      patch: {},
      createdAt: now,
    });
    const undoId = newLogicalId();
    await db.insert("docPublishUndos", {
      id: undoId,
      workspaceId: ws,
      scopeKey: userScope,
      docId: ids.doc,
      draftBodyRev: 1,
      expiresAt: now + FAR,
    });
    await db.insert("comments", {
      id: newLogicalId(),
      workspaceId: ws,
      rootKind: "doc",
      rootId: undoId,
      body: `parked-note-${slug}`,
      author: { kind: "member", id: ids.member },
      createdAt: now,
    });
    await db.insert("docDraftVersions", {
      id: ids.docVersion,
      workspaceId: ws,
      scopeKey: userScope,
      changesetId: ids.changeset,
      docId: ids.doc,
      kind: "checkpoint",
      savedAt: now,
      createdAt: now,
    });
    await db.insert("docDraftVersionBodies", {
      workspaceId: ws,
      scopeKey: userScope,
      versionId: ids.docVersion,
      contentJson: content,
    });
    await db.insert("docLinks", {
      id: newLogicalId(),
      workspaceId: ws,
      rootKind: "doc",
      rootId: ids.doc,
      targetKind: "issue",
      targetId: ids.issue,
      targetKey: "INV-1",
    });
    await db.insert("issueDocLinks", {
      workspaceId: ws,
      issueId: ids.issue,
      docId: ids.doc,
    });
    await db.insert("docGrants", {
      ...rows(newLogicalId(), teamScope),
      docId: ids.doc,
      sourceTeamId: ids.team,
      sourceScopeKey: teamScope,
      granteeTeamId: ids.team,
      role: "view",
      grantedByMemberId: ids.member,
      docNumber: 1,
      docTitle: "Doc",
      docSlug: "doc",
      docStatus: "draft",
    });
    await db.insert("agents", {
      ...rows(ids.agent, userScope),
      delegatingMemberId: ids.member,
      name: "Agent",
      status: "active",
    });
    await db.insert("agentKeys", {
      id: ids.agentKey,
      workspaceId: ws,
      agentId: ids.agent,
      keyHash: `key-hash-${slug}`,
      keyPrefix: "rmk_invented",
      scopes: ["read"],
      personalScope: false,
      createdAt: now,
    });
    const leaseId = await db.insert("issueLeases", {
      ...rows(newLogicalId(), teamScope),
      issueId: ids.issue,
      tokenHash: `lease-hash-${slug}`,
    });
    const expireJobId = await ctx.scheduler.runAfter(FAR, internal.leases.expire, {
      leaseId,
      tokenHash: `lease-hash-${slug}`,
      expiresAt: now + FAR,
    });
    await db.patch(leaseId, { expireJobId });
    await db.insert("views", {
      ...rows(newLogicalId(), teamScope),
      teamId: ids.team,
      name: "View",
      filters: {},
      display: {},
    });
    await db.insert("memberPrefs", {
      ...rows(ids.member, userScope),
      memberId: ids.member,
      pins: [],
      defaultViewsByTeam: {},
    });
    await db.insert("notes", {
      ...rows(ids.note, userScope),
      title: `private-note-${slug}`,
      mode: "quick",
      tags: [],
    });
    await db.insert("noteBodies", {
      id: ids.note,
      workspaceId: ws,
      scopeKey: userScope,
      noteId: ids.note,
      rev: 1,
      headRev: 1,
      contentJson: content,
      updatedAt: now,
    });
    await db.insert("notifications", {
      ...rows(newLogicalId(), userScope),
      recipientMemberId: ids.member,
      kind: "assigned",
      bucket: "subscribed",
      issueId: ids.issue,
      teamId: ids.team,
      issueTitle: "Issue",
    });

    const bytes = `invented bytes of ${slug}`;
    const storageId = await ctx.storage.store(new Blob([bytes]));
    await db.insert("attachments", {
      id: ids.attachment,
      workspaceId: ws,
      rootKind: "issue",
      rootId: ids.issue,
      store: "convex",
      storageId,
      contentType: "image/png",
      fileName: "invented.png",
      size: bytes.length,
      sha256: "sha",
      uploadedBy: by,
      state: "attached",
      createdAt: now,
    });
    await db.insert("workspaceStorage", {
      workspaceId: ws,
      bytes: bytes.length,
      files: 1,
      updatedAt: now,
    });
    const exportStorageId = await ctx.storage.store(new Blob([`old export of ${slug}`]));
    await db.insert("workspaceExportFiles", {
      workspaceId: ws,
      exportId: newLogicalId(),
      storageId: exportStorageId,
      table: "docs",
      page: 0,
      rows: 1,
      createdAt: now,
    });
    await db.insert("accountExportFiles", {
      userId: "invented-user",
      workspaceId: ws,
      exportId: newLogicalId(),
      storageId: await ctx.storage.store(new Blob([`${JSON.stringify({ old: slug })}\n`])),
      table: "docs",
      page: 0,
      rows: 1,
      createdAt: now,
    });
    await db.insert("externalIdentities", {
      ...rows(newLogicalId(), "ws"),
      memberId: ids.member,
      provider: "github",
      externalUserId: `gh-${slug}`,
      login: `login-${slug}`,
    });
    await db.insert("githubOAuthStates", {
      stateHash: `state-hash-${slug}`,
      kind: "install",
      workspaceId: ws,
      memberId: ids.member,
      userId: `test|${email}`,
      returnPath: "/",
      expiresAt: now + FAR,
    });
    await db.insert("importedPeople", {
      workspaceId: ws,
      id: newLogicalId(),
      source: "linear",
      externalId: `imported-user-${slug}`,
      name: "Imported Person",
      email: `imported@${slug}.example`,
      noticeVersion: "invented",
      actor: { kind: "agent", id: ids.agent },
      onBehalfOf: by,
      createdAt: now,
      expiresAt: now + FAR,
    });
    await db.insert("importedIssues", {
      workspaceId: ws,
      teamId: ids.team,
      issueId: ids.issue,
      source: "linear",
      externalId: `imported-issue-${slug}`,
      identifier: "ENG-1",
      url: "https://linear.app/invented/issue/ENG-1",
      originalCreatedAt: now,
    });
    await db.insert("githubInstallations", {
      id: ids.installation,
      workspaceId: ws,
      provider: "github",
      installationId,
      accountLogin: `account-${slug}`,
      accountType: "Organization",
      status: "active",
      installedByMemberId: ids.member,
      createdAt: now,
      updatedAt: now,
    });
    const token = await db
      .query("githubInstallationTokens")
      .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
      .first();
    if (token === null) {
      await db.insert("githubInstallationTokens", {
        installationId,
        encryptedToken: `encrypted-${slug}`,
        expiresAt: now + FAR,
      });
    }
    await db.insert("installationRepos", {
      workspaceId: ws,
      installationLogicalId: ids.installation,
      repoExternalId: "1",
      repoFullName: "invented/repo",
      defaultBranch: "main",
      isPrivate: true,
      syncedAt: now,
    });
    await db.insert("repoLinks", {
      id: newLogicalId(),
      workspaceId: ws,
      teamId: ids.team,
      installationLogicalId: ids.installation,
      provider: "github",
      repoExternalId: "1",
      repoFullName: "invented/repo",
      defaultBranch: "main",
      createdBy: by,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert("pullRequestLinks", {
      id: newLogicalId(),
      workspaceId: ws,
      rootKind: "issue",
      rootId: ids.issue,
      provider: "github",
      externalId: "pr-1",
      repoExternalId: "1",
      repoFullName: "invented/repo",
      number: 1,
      url: "https://github.example/invented/repo/pull/1",
      title: "Invented",
      state: "open",
      reviewState: "none",
      targetBranch: "main",
      isClosing: true,
      isFork: false,
      authorExternalId: "1",
      authorLogin: "author",
      trusted: true,
      externalUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert("pullRequestSyncCursors", {
      workspaceId: ws,
      repoExternalId: "1",
      number: 1,
      lastFetchStartedAt: now,
    });
    const ruleId = newLogicalId();
    await db.insert("automationRules", {
      id: ruleId,
      workspaceId: ws,
      teamId: ids.team,
      provider: "github",
      trigger: "any_open",
      action: { kind: "no_action" },
      position: 1,
      enabled: true,
      createdBy: by,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert("ruleEvaluationState", {
      workspaceId: ws,
      issueId: ids.issue,
      ruleId,
      evaluatedAt: now,
    });
    await db.insert("workspaceQuotas", {
      workspaceId: ws,
      plan: "free",
      note: `operator-note-${slug}`,
      updatedAt: now,
    });
    await db.insert("auditEvents", {
      workspaceId: ws,
      at: now,
      action: "workspace.created",
      actor: { kind: "member", id: ids.member },
      outcome: "success",
    });
    await db.insert("operations", {
      workspaceId: ws,
      operationId: newLogicalId(),
      scopeKey: "ws",
      seq: 1,
      kind: "create",
      rootKind: "issue",
      rootId: ids.issue,
      entityKind: "issue",
      entityId: ids.issue,
      patch: {},
      actor: by,
      source: "web",
      createdAt: now,
    });
    for (const [name, key] of [
      ["invitationCreates", ws],
      ["testEmailSends", ws],
      ["bodySaves", `${ws}:${ids.member}`],
      ["commentCreates", `${ws}:${ids.member}`],
      ["attachmentUploads", ids.member],
      ["agentKeyWrites", ids.agentKey],
      ["agentKeyWritesSoftCap", ids.agentKey],
      ["githubRepoRefresh", ids.installation],
      ["workspaceCreates", `test|${email}`],
    ] as const) {
      await db.insert("rateLimits", { name, key, value: 1, ts: now });
    }

    for (const epoch of [0, 1]) {
      await ctx.runMutation(components.prosemirrorSync.lib.submitSnapshot, {
        id: componentDocId(ids.doc, epoch),
        version: 1,
        content,
      });
    }
    await presence.heartbeat(
      ctx,
      presenceRoomId(ws, ids.doc),
      `${ids.member}:tab`,
      `session-${slug}`,
      10_000,
    );
    return { storageId, exportStorageId, materializeJobId, expireJobId };
  });

  return { ...ids, ...stored, slug, installationId, email };
}

export async function seedDeploymentRows(t: TestConvex) {
  const now = Date.now();
  await t.run(async (ctx) => {
    await ctx.db.insert("githubAppConfig", {
      singletonKey: "default",
      appId: "1",
      slug: "invented-app",
      htmlUrl: "https://github.example/apps/invented",
      clientId: "client",
      encryptedPem: "encrypted",
      encryptedWebhookSecret: "encrypted",
      encryptedClientSecret: "encrypted",
      createdByUserId: "test|operator",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("webhookDeliveryCursors", {
      provider: "github",
      singletonKey: "default",
      lastCheckedAt: now,
    });
    await ctx.db.insert("webhookRedeliveries", {
      provider: "github",
      deliveryGuid: "guid",
      redeliveredAt: now,
    });
    await ctx.db.insert("externalEvents", {
      provider: "github",
      deliveryId: "delivery",
      event: "pull_request",
      installationId: "inst-acme",
      status: "processed",
      attempts: 1,
      receivedAt: now,
    });
    await ctx.db.insert("accountDeletions", {
      userId: "invented-earlier-user",
      requestedAt: now,
      completedAt: now,
      sessionTokens: [],
      workspaces: [],
    });
    await ctx.db.insert("signupAllowlist", {
      emailNormalized: "owner@acme.example",
      status: "approved",
      approvedAt: now,
      updatedAt: now,
    });
  });
}

type AnyRow = Doc<TableNames> & Record<string, unknown>;

export async function allRows(t: TestConvex): Promise<Record<TableNames, AnyRow[]>> {
  return await t.run(async (ctx) => {
    const out = {} as Record<TableNames, AnyRow[]>;
    for (const table of TABLES) out[table] = (await ctx.db.query(table).collect()) as AnyRow[];
    return out;
  });
}

export function belongsTo(world: FilledWorkspace, table: TableNames, row: AnyRow): boolean {
  if (table === "rateLimits") {
    const key = String(row["key"]);
    return (
      key === world.workspaceId ||
      key.startsWith(`${world.workspaceId}:`) ||
      [world.member, world.member2, world.agentKey, world.installation].includes(key)
    );
  }
  if (table === "githubInstallationTokens") return row["installationId"] === world.installationId;
  return row["workspaceId"] === world.workspaceId;
}

export async function storesOf(t: TestConvex, world: FilledWorkspace) {
  return await t.run(async (ctx) => {
    const syncVersions: (number | null)[] = [];
    for (const epoch of [0, 1]) {
      syncVersions.push(
        await ctx.runQuery(components.prosemirrorSync.lib.latestVersion, {
          id: componentDocId(world.doc, epoch),
        }),
      );
    }
    const room = await presence.listRoom(ctx, presenceRoomId(world.workspaceId, world.doc), false);
    return {
      syncVersions,
      presence: room.length,
      file: (await ctx.db.system.get(world.storageId)) !== null,
      exportFile: (await ctx.db.system.get(world.exportStorageId)) !== null,
      materializeJob: (await ctx.db.system.get(world.materializeJobId))?.state.kind,
      expireJob: (await ctx.db.system.get(world.expireJobId))?.state.kind,
    };
  });
}

export async function drain(t: TestConvex): Promise<void> {
  for (let round = 0; round < 500; round++) {
    vi.advanceTimersByTime(5);
    await t.finishInProgressScheduledFunctions();
    const due = await t.run(async (ctx) => {
      const jobs = await ctx.db.system.query("_scheduled_functions").collect();
      return jobs.filter(
        (job) =>
          (job.state.kind === "pending" || job.state.kind === "inProgress") &&
          job.scheduledTime <= Date.now() + 100,
      ).length;
    });
    if (due === 0) return;
  }
  throw new Error("the scheduled jobs never settled");
}
