import { splitSections } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { vi } from "vitest";
import { api } from "../convex/_generated/api";
import { hashToken } from "../convex/lib/tokens";
import { mintOAuthState } from "../convex/lib/githubSetup";
import type { Attacker, LegitActor, World } from "./crossTeamWorld";

type Args = Record<string, unknown>;

export type Allowance = {
  reason: string;
  writes: readonly string[];
  changesObserved?: true;
};

export type PublicCase = {
  as: LegitActor;
  args: (w: World) => Args | Promise<Args>;
  identityOnly?: true;
  observe?: (w: World, args: Args, reader?: "alice" | "olivia") => Promise<unknown>;
  allowed?: Partial<Record<Attacker, Allowance>>;
  codes?: Partial<Record<Attacker, { reason: string; codes: readonly string[] }>>;
};

const text = (value: string) => ({ type: "text", text: value });
export const paragraphs = (...values: string[]) => ({
  type: "doc",
  content: values.map((value) => ({
    type: "paragraph",
    content: value === "" ? [] : [text(value)],
  })),
});

const HEADED = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Alpha")] },
    { type: "paragraph", content: [text("first")] },
    { type: "heading", attrs: { level: 1 }, content: [text("Beta")] },
    { type: "paragraph", content: [text("second")] },
  ],
};

function appendSteps(json: unknown, value: string): string[] {
  const tr = new Transform(Node.fromJSON(editorSchema, json));
  tr.insert(
    tr.doc.content.size,
    editorSchema.nodes.paragraph!.create(null, editorSchema.text(value)),
  );
  return tr.steps.map((step) => JSON.stringify(step.toJSON()));
}

const ws = (w: World) => ({ workspaceId: w.workspaceId });

const otState = async (w: World, args: Args, reader: "alice" | "olivia" = "alice") => {
  const { docId, otEpoch } = args as { docId: string; otEpoch: number };
  const session = { ...ws(w), docId, otEpoch };
  return {
    steps: await w.as[reader].query(api.docsCollab.getSteps, { ...session, version: 1 }),
    snapshot: await w.as[reader].query(api.docsCollab.getSnapshot, session),
  };
};

const presence = async (w: World, args: Args, reader: "alice" | "olivia" = "alice") =>
  await w.as[reader].query(api.docsPresence.list, {
    ...ws(w),
    docId: (args as { docId?: string }).docId ?? (await onlyDocId(w)),
  });

const onlyDocId = async (w: World) =>
  await w.t.run(async (ctx) => (await ctx.db.query("docs").first())!.id);
const op = (w: World) => ({ workspaceId: w.workspaceId, operationId: newLogicalId() });

export const viewFilters = (w: World, scopeKey: string) =>
  scopeKey === w.scopeA ? { v: 1, teams: [w.teamA] } : { v: 1 };

export const rows = {
  async issue(w: World, extra: Args = {}) {
    const issueId = newLogicalId();
    await w.as.alice.mutation(api.issues.createIssue, {
      ...op(w),
      issueId,
      teamId: w.teamA,
      title: "Victim issue",
      ...extra,
    });
    return issueId;
  },
  async deletedIssue(w: World) {
    const issueId = await rows.issue(w);
    await w.as.alice.mutation(api.issues.deleteIssues, { ...op(w), issueIds: [issueId] });
    return issueId;
  },
  async doc(w: World, scopeKey: string = w.scopeA, content: unknown = paragraphs("secret plan")) {
    const docId = newLogicalId();
    await w.as.alice.mutation(api.docs.createDocWithBody, {
      ...op(w),
      bodyOperationId: newLogicalId(),
      docId,
      scopeKey,
      title: "Victim doc",
      content,
    });
    return docId;
  },
  async publishedDoc(w: World) {
    const docId = await rows.doc(w, `user:${w.members.alice}`);
    await w.as.alice.mutation(api.docs.publishDoc, { ...op(w), docId, toScopeKey: w.scopeA });
    return docId;
  },
  async folder(w: World) {
    const folderId = newLogicalId();
    await w.as.olivia.mutation(api.docFolders.createDocFolder, {
      ...op(w),
      folderId,
      scopeKey: w.scopeA,
      name: "Victim folder",
    });
    return folderId;
  },
  async comment(w: World) {
    const issueId = await rows.issue(w);
    const commentId = await w.as.alice
      .mutation(api.comments.addComment, {
        ...op(w),
        rootKind: "issue",
        rootId: issueId,
        body: "Victim comment",
      })
      .then((result) => (result as { commentId: string }).commentId);
    return { issueId, commentId };
  },
  async note(w: World) {
    const noteId = newLogicalId();
    await w.as.alice.mutation(api.notes.createNote, {
      ...op(w),
      noteId,
      title: "Victim note",
      mode: "quick",
    });
    return noteId;
  },
  async view(w: World, scopeKey: string = w.scopeA) {
    const viewId = newLogicalId();
    await w.as.alice.mutation(api.views.createView, {
      ...op(w),
      viewId,
      scopeKey,
      name: "Victim view",
      filters: viewFilters(w, scopeKey),
      display: { layout: "list", groupBy: "none", orderBy: "manual" },
    });
    return viewId;
  },
  async label(w: World) {
    const { labelId } = await w.as.olivia.mutation(api.labels.createLabel, {
      ...op(w),
      scopeKey: w.scopeA,
      name: "victim",
      color: "#ff0000",
    });
    return labelId;
  },
  async project(w: World) {
    const { projectId } = await w.as.olivia.mutation(api.projects.createProject, {
      ...op(w),
      scopeKey: w.scopeA,
      name: "Victim project",
    });
    return projectId;
  },
  async sprint(w: World) {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const { sprintId } = await w.as.olivia.mutation(api.sprints.createSprint, {
      ...op(w),
      teamId: w.teamA,
      startsOn: day(-3),
      endsOn: day(10),
    });
    return sprintId;
  },
  async status(w: World) {
    const { statusId } = await w.as.olivia.mutation(api.statuses.createStatus, {
      ...op(w),
      teamId: w.teamA,
      name: "Victim status",
      category: "started",
    });
    return statusId;
  },
  async notification(w: World) {
    await w.as.olivia.mutation(api.issues.createIssue, {
      ...op(w),
      issueId: newLogicalId(),
      teamId: w.teamA,
      title: "For Alice",
      assigneeMemberId: w.members.alice,
    });
    return await w.t.run(async (ctx) => {
      const row = (await ctx.db.query("notifications").collect()).find(
        (entry) => entry.recipientMemberId === w.members.alice,
      );
      if (row === undefined) throw new Error("no notification was emitted");
      return row.id;
    });
  },
  async changeset(w: World) {
    const changesetId = newLogicalId();
    await w.as.alice.mutation(api.changesets.createChangeset, {
      ...op(w),
      changesetId,
      name: "Victim changeset",
    });
    return changesetId;
  },
  async changesetWithOp(w: World) {
    const changesetId = await rows.changeset(w);
    await w.as.alice.mutation(api.changesets.appendChangesetOp, {
      ...op(w),
      changesetId,
      op: issueCreateOp(w, newLogicalId()),
    });
    return changesetId;
  },
  async invitation(w: World) {
    return await w.as.olivia.mutation(api.invitations.createInvitation, {
      ...ws(w),
      email: "invitee@example.com",
      role: "member",
      teamIds: [w.teamA],
    });
  },
  async joinRequest(w: World) {
    const { requestId } = await w.as.carol.mutation(api.joinRequests.requestToJoinTeam, {
      ...ws(w),
      teamId: w.teamA,
    });
    return requestId;
  },
  async agent(w: World) {
    const { agentId } = await w.as.alice.mutation(api.agents.createAgent, {
      ...ws(w),
      name: "Victim agent",
    });
    return agentId;
  },
  async agentKey(w: World) {
    const agentId = await rows.agent(w);
    const { keyId } = await w.as.alice.mutation(api.agents.mintAgentKey, {
      ...ws(w),
      agentId,
      scopes: ["read", "publish"],
    });
    return { agentId, keyId };
  },
  async lease(w: World) {
    const issueId = await rows.issue(w);
    const { agentId } = await w.as.alice.mutation(api.agents.createAgent, {
      ...ws(w),
      name: "Leasing agent",
    });
    await w.t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("issueLeases", {
        id: newLogicalId(),
        workspaceId: w.workspaceId,
        scopeKey: w.scopeA,
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "member", id: w.members.alice },
        issueId,
        holder: {
          agentId,
          agentName: "Leasing agent",
          onBehalfOfMemberId: w.members.alice,
          claimedAt: now,
          expiresAt: now + 600_000,
        },
        tokenHash: await hashToken("lease-token"),
      });
    });
    return issueId;
  },
  async installation(w: World) {
    const installationId = newLogicalId();
    const now = Date.now();
    await w.t.run(async (ctx) => {
      await ctx.db.insert("githubInstallations", {
        id: installationId,
        workspaceId: w.workspaceId,
        provider: "github",
        installationId: "1001",
        accountLogin: "acme",
        accountType: "Organization",
        status: "active",
        installedByMemberId: w.members.olivia,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("installationRepos", {
        workspaceId: w.workspaceId,
        installationLogicalId: installationId,
        repoExternalId: "555",
        repoFullName: "acme/app",
        defaultBranch: "main",
        isPrivate: true,
        syncedAt: now,
      });
    });
    return installationId;
  },
  async externalIdentity(w: World, memberId: string) {
    const now = Date.now();
    await w.t.run(async (ctx) => {
      await ctx.db.insert("externalIdentities", {
        id: newLogicalId(),
        workspaceId: w.workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "system", id: "system" },
        memberId,
        provider: "github",
        externalUserId: "42",
        login: "alice-gh",
      });
    });
  },
  async repoLink(w: World) {
    await rows.installation(w);
    const { repoLinkId } = await w.as.olivia.mutation(api.github.linkRepo, {
      ...ws(w),
      teamId: w.teamA,
      repoExternalId: "555",
    });
    return repoLinkId;
  },
  async rule(w: World) {
    const statusId = await rows.status(w);
    const { ruleId } = await w.as.olivia.mutation(api.github.createRule, {
      ...ws(w),
      teamId: w.teamA,
      trigger: "all_closing_merged",
      action: { kind: "set_status", statusId },
      position: 500,
    });
    return ruleId;
  },
  async confirmation(w: World) {
    const { token, hash } = await mintOAuthState();
    const now = Date.now();
    await w.t.run(async (ctx) => {
      await ctx.db.insert("githubOAuthStates", {
        stateHash: hash,
        kind: "user_oauth",
        workspaceId: w.workspaceId,
        memberId: w.members.alice,
        userId: w.identities.alice.tokenIdentifier,
        returnPath: "/w/rumik/settings/github",
        expiresAt: now + 600_000,
        callbackCompletedAt: now,
        pendingResult: { externalUserId: "42", login: "alice-gh" },
      });
    });
    return token;
  },
  async otDoc(w: World) {
    const docId = await rows.doc(w, w.scopeA, paragraphs("one"));
    const { otEpoch } = await w.as.alice.mutation(api.docsCollab.enterOt, { ...ws(w), docId });
    return { docId, otEpoch };
  },
  async grant(w: World) {
    const docId = await rows.doc(w);
    await w.as.olivia.mutation(api.docGrants.grantToTeam, {
      ...op(w),
      grantId: newLogicalId(),
      docId,
      granteeTeamId: w.teamB,
      role: "view",
    });
    return docId;
  },
  async upload(w: World) {
    const rootId = await rows.issue(w);
    const { attachmentId } = await w.as.alice.mutation(api.attachments.generateUploadUrl, {
      ...ws(w),
      teamId: w.teamA,
      rootKind: "issue",
      rootId,
      size: 64,
      contentType: "image/png",
    });
    const bytes = new Uint8Array(64);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const storageId = await w.t.run((ctx) => ctx.storage.store(new Blob([bytes])));
    return { teamId: w.teamA, rootId, attachmentId, storageId };
  },
};

export function issueCreateOp(w: World, issueId: string, teamId: string = w.teamA) {
  return {
    opType: "create",
    targetKind: "issue",
    targetId: issueId,
    targetScopeKey: `team:${teamId}`,
    patch: { issueId, teamId, title: "Drafted" },
  };
}

const onRow =
  (key: string, make: (w: World) => Promise<string>, extra: Args | ((w: World) => Args) = {}) =>
  async (w: World) => {
    const id = await make(w);
    return { ...op(w), [key]: id, ...(typeof extra === "function" ? extra(w) : extra) };
  };

const ownWorkspaceOnly = (what: string, writes: readonly string[]): Allowance => ({
  reason: `No id of the victim workspace is in the args: ${what} in the caller's own workspace`,
  writes,
});
const smugglingOwn = (what: string, writes: readonly string[]) => ({
  otherOwnerSmuggling: ownWorkspaceOnly(what, writes),
});

const SIGNED_IN: readonly Attacker[] = [
  "outsider",
  "otherOwnerInVictim",
  "otherOwnerSmuggling",
  "teamBMember",
  "teamBLead",
  "suspended",
  "removed",
];
const everySignedIn = (allowance: Allowance) =>
  Object.fromEntries(SIGNED_IN.map((attacker) => [attacker, allowance])) as Partial<
    Record<Attacker, Allowance>
  >;
const everyMember = (allowance: Allowance) => ({
  teamBMember: allowance,
  teamBLead: allowance,
  otherOwnerSmuggling: allowance,
});

const skippedForeignIds = {
  otherOwnerSmuggling: {
    reason: "A batch skips ids outside the caller's workspace and reports them as skipped",
    writes: [],
  },
} satisfies Partial<Record<Attacker, Allowance>>;

const OPS = ["operations", "scopeSequences"] as const;

const keptOwn = (what: string, writes: readonly string[]) => ({
  formerMember: {
    reason: `Own rows outlive team membership: ${what}`,
    writes,
  },
});

const withFormer = (
  base: Partial<Record<Attacker, Allowance>>,
  former: Partial<Record<Attacker, Allowance>>,
): Partial<Record<Attacker, Allowance>> => ({ ...base, ...former });

const RETURN_PATH = "/w/rumik/settings/github";

export const PUBLIC_WRITE_CASES: Record<string, PublicCase> = {
  "agents:createAgent": {
    as: "alice",
    args: (w) => ({ ...ws(w), name: "Another agent" }),
    allowed: withFormer(
      everyMember({
        reason: "Any active member creates their own agent (docs/features/agents.md)",
        writes: ["agents", "auditEvents", "operations", "scopeSequences"],
      }),
      keptOwn("an agent", ["agents", "auditEvents", ...OPS]),
    ),
  },
  "agents:archiveAgent": {
    as: "alice",
    args: async (w) => ({ ...ws(w), agentId: await rows.agent(w) }),
    allowed: keptOwn("their agent", ["agents", "agentKeys", "auditEvents", ...OPS]),
  },
  "agents:mintAgentKey": {
    as: "alice",
    args: async (w) => ({ ...ws(w), agentId: await rows.agent(w), scopes: ["read", "publish"] }),
    allowed: keptOwn("a key of their agent, which reaches what they reach now", [
      "agentKeys",
      "auditEvents",
      ...OPS,
    ]),
  },
  "agents:revokeAgentKey": {
    as: "alice",
    args: async (w) => ({ ...ws(w), ...(await rows.agentKey(w)) }),
    allowed: keptOwn("a key of their agent", ["agentKeys", "auditEvents", ...OPS]),
  },

  "attachments:generateUploadUrl": {
    as: "alice",
    args: async (w) => ({
      ...ws(w),
      teamId: w.teamA,
      rootKind: "issue",
      rootId: await rows.issue(w),
      size: 64,
      contentType: "image/png",
    }),
  },
  "attachments:finalize": {
    as: "alice",
    args: async (w) => ({ ...ws(w), rootKind: "issue", ...(await rows.upload(w)) }),
  },

  "bodies:saveBody": {
    as: "alice",
    args: onRow("rootId", (w) => rows.issue(w), {
      rootKind: "issue",
      baseRev: 0,
      content: paragraphs("overwritten"),
    }),
  },

  "changesets:createChangeset": {
    as: "alice",
    args: (w) => ({ ...op(w), changesetId: newLogicalId(), name: "Draft" }),
    allowed: withFormer(
      everyMember({
        reason: "A changeset is private to its author (their own user: scope)",
        writes: ["changesets", "operations", "scopeSequences"],
      }),
      keptOwn("a private changeset", ["changesets", ...OPS]),
    ),
  },
  "changesets:appendChangesetOp": {
    as: "alice",
    args: onRow("changesetId", rows.changeset, (w) => ({
      op: issueCreateOp(w, newLogicalId()),
    })),
  },
  "changesets:discardChangeset": {
    as: "alice",
    args: onRow("changesetId", rows.changesetWithOp),
    allowed: keptOwn("their private changeset", ["changesets", "changesetOps", ...OPS]),
  },
  "changesets:saveDocDraft": {
    as: "alice",
    args: async (w) => ({
      ...op(w),
      changesetId: newLogicalId(),
      docId: await rows.doc(w),
      baseRev: 1,
      contentJson: JSON.stringify(paragraphs("drafted")),
    }),
  },
  "changesets:publishChangeset": {
    as: "alice",
    args: onRow("changesetId", rows.changesetWithOp),
  },

  "comments:addComment": {
    as: "alice",
    args: onRow("rootId", (w) => rows.issue(w), { rootKind: "issue", body: "Injected" }),
  },
  "comments:editComment": {
    as: "alice",
    args: async (w) => ({ ...op(w), commentId: (await rows.comment(w)).commentId, body: "Edited" }),
  },
  "comments:deleteComment": {
    as: "alice",
    args: async (w) => ({ ...op(w), commentId: (await rows.comment(w)).commentId }),
  },

  "docFolders:createDocFolder": {
    as: "alice",
    args: (w) => ({ ...op(w), folderId: newLogicalId(), scopeKey: w.scopeA, name: "Injected" }),
  },
  "docFolders:updateDocFolder": {
    as: "alice",
    args: onRow("folderId", rows.folder, { name: "Renamed" }),
  },
  "docFolders:archiveDocFolder": { as: "olivia", args: onRow("folderId", rows.folder) },

  "docGrants:grantToTeam": {
    as: "olivia",
    args: async (w) => ({
      ...op(w),
      grantId: newLogicalId(),
      docId: await rows.doc(w),
      granteeTeamId: w.teamB,
      role: "edit",
    }),
  },
  "docGrants:revokeDocGrant": {
    as: "olivia",
    args: async (w) => ({ ...ws(w), docId: await rows.grant(w), granteeTeamId: w.teamB }),
  },

  "docs:createDoc": {
    as: "alice",
    args: (w) => ({ ...op(w), docId: newLogicalId(), scopeKey: w.scopeA, title: "Injected" }),
  },
  "docs:createDocWithBody": {
    as: "alice",
    args: (w) => ({
      ...op(w),
      bodyOperationId: newLogicalId(),
      docId: newLogicalId(),
      scopeKey: w.scopeA,
      title: "Injected",
      content: paragraphs("injected"),
    }),
  },
  "docs:updateDoc": {
    as: "alice",
    args: onRow("docId", (w) => rows.doc(w), { patch: { title: "Renamed" } }),
  },
  "docs:moveDoc": {
    as: "alice",
    args: async (w) => ({
      ...op(w),
      docId: await rows.doc(w),
      folderId: await rows.folder(w),
    }),
  },
  "docs:setDocEditMode": {
    as: "alice",
    args: onRow("docId", (w) => rows.doc(w), { mode: "publish" }),
  },
  "docs:splitDoc": {
    as: "alice",
    args: async (w) => ({
      ...op(w),
      docId: await rows.doc(w, w.scopeA, HEADED),
      baseRev: 1,
      folderId: newLogicalId(),
      sections: splitSections(HEADED).map((section) => ({
        from: section.from,
        to: section.to,
        heading: section.heading,
        docId: newLogicalId(),
        title: section.heading,
      })),
    }),
  },
  "docs:deleteDoc": { as: "alice", args: onRow("docId", (w) => rows.doc(w)) },
  "docs:restoreDoc": {
    as: "alice",
    args: async (w) => {
      const docId = await rows.doc(w);
      await w.as.alice.mutation(api.docs.deleteDoc, { ...op(w), docId });
      return { ...op(w), docId };
    },
  },
  "docs:purgeDoc": {
    as: "olivia",
    args: async (w) => {
      const docId = await rows.doc(w);
      await w.as.alice.mutation(api.docs.deleteDoc, { ...op(w), docId });
      return { ...op(w), docId };
    },
  },
  "docs:archiveDoc": { as: "alice", args: onRow("docId", (w) => rows.doc(w)) },
  "docs:publishDoc": {
    as: "alice",
    args: onRow(
      "docId",
      (w) => rows.doc(w, `user:${w.members.alice}`),
      (w) => ({
        toScopeKey: w.scopeA,
      }),
    ),
  },
  "docs:undoPublish": { as: "alice", args: onRow("docId", (w) => rows.publishedDoc(w)) },

  "docsCollab:enterOt": {
    as: "alice",
    args: async (w) => ({ ...ws(w), docId: await rows.doc(w) }),
  },
  "docsCollab:submitSteps": {
    as: "alice",
    observe: otState,
    args: async (w) => ({
      ...ws(w),
      ...(await rows.otDoc(w)),
      version: 1,
      clientId: "a",
      steps: appendSteps(paragraphs("one"), "typed"),
    }),
  },
  "docsCollab:submitSnapshot": {
    as: "alice",
    observe: otState,
    args: async (w) => {
      const session = await rows.otDoc(w);
      await w.as.alice.mutation(api.docsCollab.submitSteps, {
        ...ws(w),
        ...session,
        version: 1,
        clientId: "a",
        steps: appendSteps(paragraphs("one"), "typed"),
      });
      return {
        ...ws(w),
        ...session,
        version: 2,
        content: JSON.stringify(paragraphs("one", "typed")),
      };
    },
  },
  "docsCollab:mergeIncoming": {
    as: "alice",
    observe: async (w, args, reader = "alice") => {
      const { docId } = args as { docId: string };
      const doc = await w.as[reader].query(api.docs.getDoc, { ...ws(w), docId });
      return await otState(w, { docId, otEpoch: doc!.otSession!.epoch }, reader);
    },
    args: async (w) => ({
      ...ws(w),
      docId: (await rows.otDoc(w)).docId,
      baseBodyRev: 1,
      content: paragraphs("one", "merged"),
    }),
  },

  "docsPresence:heartbeat": {
    as: "alice",
    observe: presence,
    args: async (w) => ({ ...ws(w), docId: await rows.doc(w), sessionId: newLogicalId() }),
  },
  "docsPresence:leave": {
    as: "alice",
    args: async (w) => {
      const { sessionToken } = (await w.as.alice.mutation(api.docsPresence.heartbeat, {
        ...ws(w),
        docId: await rows.doc(w),
        sessionId: newLogicalId(),
      })) as { sessionToken: string };
      return { ...ws(w), sessionToken };
    },
    observe: presence,
    allowed: {
      ...everyMember({
        reason:
          "The capability of 'leave' is the secret sessionToken, returned only to its own session; no id yields it",
        writes: [],
        changesObserved: true,
      }),
      formerMember: {
        reason: "Their own session token: leaving it is all it can do",
        writes: [],
        changesObserved: true,
      },
    },
  },

  "emailActions:sendTestEmail": {
    as: "olivia",
    args: (w) => ({ ...ws(w) }),
    allowed: smugglingOwn("the owner mails themselves", ["_scheduled_functions"]),
  },

  "github:startManifestSetup": {
    as: "olivia",
    args: (w) => {
      for (const name of [
        "GITHUB_APP_ID",
        "GITHUB_APP_SLUG",
        "GITHUB_APP_PRIVATE_KEY",
        "GITHUB_APP_WEBHOOK_SECRET",
        "GITHUB_APP_CLIENT_ID",
        "GITHUB_APP_CLIENT_SECRET",
      ]) {
        vi.stubEnv(name, "");
      }
      vi.stubEnv("GITHUB_APP_MANIFEST_SETUP_ENABLED", "true");
      const operators = [w.identities.olivia.email, w.identities.otherOwner.email];
      vi.stubEnv("INSTANCE_OPERATOR_EMAILS", operators.join(","));
      return { ...ws(w), returnPath: RETURN_PATH };
    },
    allowed: smugglingOwn("an operator starts the setup", ["githubOAuthStates"]),
  },
  "github:startInstallation": {
    as: "olivia",
    args: (w) => ({ ...ws(w), returnPath: RETURN_PATH }),
    allowed: smugglingOwn("an owner starts an installation", ["githubOAuthStates"]),
  },
  "github:startUserOAuth": {
    as: "alice",
    args: (w) => ({ ...ws(w), returnPath: RETURN_PATH }),
    allowed: withFormer(
      everyMember({
        reason: "Any member links their own GitHub account; the state row names the caller",
        writes: ["githubOAuthStates"],
      }),
      keptOwn("linking their GitHub account", ["githubOAuthStates"]),
    ),
  },
  "github:confirmFlow": {
    as: "alice",
    args: async (w) => ({ ...ws(w), state: await rows.confirmation(w) }),
    allowed: keptOwn("linking their GitHub account", [
      "githubOAuthStates",
      "externalIdentities",
      ...OPS,
    ]),
  },
  "github:disconnectInstallation": {
    as: "olivia",
    args: async (w) => {
      await rows.installation(w);
      return { ...ws(w) };
    },
  },
  "github:disconnectExternalIdentity": {
    as: "alice",
    args: async (w) => {
      await rows.externalIdentity(w, w.members.alice);
      return { ...ws(w) };
    },
    allowed: withFormer(
      everyMember({
        reason: "Takes no id: it archives only the caller's own identity, so this is a no-op",
        writes: [],
      }),
      keptOwn("their GitHub identity", ["externalIdentities", ...OPS]),
    ),
  },
  "github:refreshInstallationRepos": {
    as: "olivia",
    args: async (w) => {
      await rows.installation(w);
      return { ...ws(w) };
    },
    allowed: {
      teamBLead: {
        reason:
          "Any team lead refreshes the workspace's repository cache (docs/features/github-integration.md)",
        writes: ["_scheduled_functions"],
      },
    },
  },
  "github:linkRepo": {
    as: "olivia",
    args: async (w) => {
      await rows.installation(w);
      return { ...ws(w), teamId: w.teamA, repoExternalId: "555" };
    },
  },
  "github:unlinkRepo": {
    as: "olivia",
    args: async (w) => ({ ...ws(w), repoLinkId: await rows.repoLink(w) }),
  },
  "github:createRule": {
    as: "olivia",
    args: async (w) => ({
      ...ws(w),
      teamId: w.teamA,
      trigger: "all_closing_merged",
      action: { kind: "set_status", statusId: await rows.status(w) },
      position: 500,
    }),
  },
  "github:updateRule": {
    as: "olivia",
    args: async (w) => ({ ...ws(w), ruleId: await rows.rule(w), patch: { position: 900 } }),
  },
  "github:archiveRule": {
    as: "olivia",
    args: async (w) => ({ ...ws(w), ruleId: await rows.rule(w) }),
  },
  "github:seedDefaultRules": {
    as: "olivia",
    args: async (w) => {
      await w.t.run(async (ctx) => {
        for (const rule of await ctx.db.query("automationRules").collect()) {
          await ctx.db.delete(rule._id);
        }
      });
      return { ...ws(w), teamId: w.teamA };
    },
  },

  "invitations:createInvitation": {
    as: "olivia",
    args: (w) => ({
      ...ws(w),
      email: "friend@example.com",
      role: "member",
      teamIds: [w.teamA],
    }),
  },
  "invitations:revokeInvitation": {
    as: "olivia",
    args: async (w) => ({ ...ws(w), invitationId: (await rows.invitation(w)).invitationId }),
  },
  "invitations:acceptInvitation": {
    as: "invitee",
    identityOnly: true,
    args: async (w) => ({ token: (await rows.invitation(w)).token }),
    codes: {
      suspended: { reason: "Not the invited email; membership is not read", codes: ["FORBIDDEN"] },
      removed: { reason: "Not the invited email; membership is not read", codes: ["FORBIDDEN"] },
    },
  },

  "issues:createIssue": {
    as: "alice",
    args: (w) => ({ ...op(w), issueId: newLogicalId(), teamId: w.teamA, title: "Injected" }),
  },
  "issues:updateIssue": {
    as: "alice",
    args: onRow("issueId", (w) => rows.issue(w), { patch: { title: "Renamed" } }),
  },
  "issues:updateIssues": {
    allowed: skippedForeignIds,
    as: "alice",
    args: async (w) => ({ ...op(w), issueIds: [await rows.issue(w)], patch: { priority: 1 } }),
  },
  "issues:takeIssue": { as: "alice", args: onRow("issueId", (w) => rows.issue(w)) },
  "issues:archiveIssue": { as: "alice", args: onRow("issueId", (w) => rows.issue(w)) },
  "issues:archiveIssues": {
    allowed: skippedForeignIds,
    as: "alice",
    args: async (w) => ({ ...op(w), issueIds: [await rows.issue(w)] }),
  },
  "issues:deleteIssues": {
    allowed: skippedForeignIds,
    as: "alice",
    args: async (w) => ({ ...op(w), issueIds: [await rows.issue(w)] }),
  },
  "issues:restoreIssues": {
    allowed: skippedForeignIds,
    as: "alice",
    args: async (w) => ({ ...op(w), issueIds: [await rows.deletedIssue(w)] }),
  },
  "issues:purgeIssues": {
    allowed: skippedForeignIds,
    as: "olivia",
    args: async (w) => ({ ...op(w), issueIds: [await rows.deletedIssue(w)] }),
  },
  "issues:moveIssue": {
    as: "olivia",
    args: onRow(
      "issueId",
      (w) => rows.issue(w),
      (w) => ({ toTeamId: w.teamB }),
    ),
  },
  "issues:releaseLease": { as: "alice", args: onRow("issueId", rows.lease) },

  "joinRequests:requestToJoinTeam": {
    as: "carol",
    args: (w) => ({ ...ws(w), teamId: w.teamA }),
    allowed: {
      ...keptOwn("asking to come back is a request, not membership", [
        "teamJoinRequests",
        "notifications",
        ...OPS,
      ]),
      teamBMember: {
        reason:
          "Asking to join a team is open to any active member; a lead decides (docs/features/workspace-and-teams.md)",
        writes: ["teamJoinRequests", "notifications", "operations", "scopeSequences"],
      },
      teamBLead: {
        reason: "Same as teamBMember: a request is not membership",
        writes: ["teamJoinRequests", "notifications", "operations", "scopeSequences"],
      },
    },
  },
  "joinRequests:cancelJoinRequest": {
    as: "carol",
    args: async (w) => ({ ...ws(w), requestId: await rows.joinRequest(w) }),
  },
  "joinRequests:decideJoinRequest": {
    as: "olivia",
    args: async (w) => ({ ...ws(w), requestId: await rows.joinRequest(w), approve: true }),
  },

  "labels:createLabel": {
    as: "olivia",
    args: (w) => ({ ...op(w), scopeKey: w.scopeA, name: "injected", color: "#00ff00" }),
  },
  "labels:updateLabel": { as: "olivia", args: onRow("labelId", rows.label, { name: "renamed" }) },

  "memberPrefs:updateMemberPrefs": {
    as: "alice",
    args: (w) => ({ ...op(w), autoStartOnBranchCopy: true }),
    allowed: withFormer(
      everyMember({
        reason: "Takes no id: it writes only the caller's own preferences",
        writes: ["memberPrefs", "operations", "scopeSequences"],
      }),
      keptOwn("their preferences", ["memberPrefs", ...OPS]),
    ),
  },

  "members:updateMemberRole": {
    as: "olivia",
    args: (w) => ({ ...ws(w), memberId: w.members.alice, role: "admin" }),
  },
  "members:suspendMember": {
    as: "olivia",
    args: (w) => ({ ...ws(w), memberId: w.members.alice }),
  },
  "members:reactivateMember": {
    as: "olivia",
    args: (w) => ({ ...ws(w), memberId: w.members.suspended }),
  },
  "members:removeMember": {
    as: "olivia",
    args: (w) => ({ ...ws(w), memberId: w.members.alice }),
  },

  "members:setMyUsername": {
    as: "alice",
    args: (w) => ({ ...ws(w), username: `user-${newLogicalId().slice(-8)}` }),
    allowed: withFormer(
      everyMember({
        reason: "Takes no id: it writes only the caller's own username",
        writes: ["members", "operations", "scopeSequences"],
      }),
      keptOwn("their username", ["members", ...OPS]),
    ),
  },

  "notes:createNote": {
    as: "alice",
    args: (w) => ({ ...op(w), noteId: newLogicalId(), title: "Note", mode: "quick" }),
    allowed: withFormer(
      everyMember({
        reason: "A note is private to its author (their own user: scope)",
        writes: ["notes", "operations", "scopeSequences"],
      }),
      keptOwn("a private note", ["notes", ...OPS]),
    ),
  },
  "notes:updateNote": {
    as: "alice",
    args: onRow("noteId", rows.note, { patch: { title: "Renamed" } }),
    allowed: keptOwn("their private note", ["notes", ...OPS]),
  },
  "notes:archiveNote": {
    as: "alice",
    args: onRow("noteId", rows.note),
    allowed: keptOwn("their private note", ["notes", ...OPS]),
  },
  "notes:saveNoteBody": {
    as: "alice",
    args: onRow("noteId", rows.note, { baseRev: 0, content: paragraphs("overwritten") }),
    allowed: keptOwn("their private note", ["notes", "noteBodies", ...OPS]),
  },

  "notifications:markRead": { as: "alice", args: onRow("notificationId", rows.notification) },
  "notifications:markUnread": {
    as: "alice",
    args: async (w) => {
      const notificationId = await rows.notification(w);
      await w.as.alice.mutation(api.notifications.markRead, { ...op(w), notificationId });
      return { ...op(w), notificationId };
    },
  },
  "notifications:markAllRead": {
    as: "alice",
    args: async (w) => ({ ...op(w), notificationIds: [await rows.notification(w)] }),
    allowed: withFormer(
      everyMember({
        reason:
          "Ids of other members are skipped; only a replay marker in the caller's own user: scope is written",
        writes: ["operations", "scopeSequences"],
      }),
      keptOwn("their notifications", OPS),
    ),
  },
  "notifications:archiveNotification": {
    as: "alice",
    args: onRow("notificationId", rows.notification),
  },

  "projects:createProject": {
    as: "olivia",
    args: (w) => ({ ...op(w), scopeKey: w.scopeA, name: "Injected" }),
  },
  "projects:updateProject": {
    as: "olivia",
    args: onRow("projectId", rows.project, { name: "Renamed" }),
  },

  "sprints:createSprint": {
    as: "olivia",
    args: (w) => ({ ...op(w), teamId: w.teamA, startsOn: "2099-02-02", endsOn: "2099-02-15" }),
  },
  "sprints:updateSprint": {
    as: "olivia",
    args: onRow("sprintId", rows.sprint, { name: "Renamed" }),
  },
  "sprints:archiveSprint": { as: "olivia", args: onRow("sprintId", rows.sprint) },
  "sprints:closeSprint": { as: "olivia", args: onRow("sprintId", rows.sprint) },

  "statuses:createStatus": {
    as: "olivia",
    args: (w) => ({ ...op(w), teamId: w.teamA, name: "Injected", category: "started" }),
  },
  "statuses:updateStatus": {
    as: "olivia",
    args: onRow("statusId", rows.status, { name: "Renamed" }),
  },

  "teams:createTeam": {
    as: "olivia",
    args: (w) => ({ ...ws(w), name: "Team C", key: "TMC" }),
    allowed: smugglingOwn("an admin creates a team", [
      "teams",
      "auditEvents",
      "members",
      "teamMembers",
      "statuses",
      "automationRules",
      "operations",
      "scopeSequences",
      "issueCounters",
    ]),
  },
  "teams:updateTeam": {
    as: "olivia",
    args: (w) => ({ ...ws(w), teamId: w.teamA, name: "Renamed" }),
  },
  "teams:addTeamMember": {
    as: "olivia",
    args: (w) => ({ ...ws(w), teamId: w.teamA, memberId: w.members.teamBMember }),
  },
  "teams:removeTeamMember": {
    as: "olivia",
    args: (w) => ({ ...ws(w), teamId: w.teamA, memberId: w.members.alice }),
  },
  "teams:setTeamMemberRole": {
    as: "olivia",
    args: (w) => ({ ...ws(w), teamId: w.teamA, memberId: w.members.alice, role: "lead" }),
  },

  "views:createView": {
    as: "alice",
    args: (w) => ({
      ...op(w),
      viewId: newLogicalId(),
      scopeKey: w.scopeA,
      name: "Injected",
      filters: viewFilters(w, w.scopeA),
      display: { layout: "list", groupBy: "none", orderBy: "manual" },
    }),
  },
  "views:updateView": { as: "alice", args: onRow("viewId", (w) => rows.view(w), { name: "New" }) },
  "views:archiveView": { as: "alice", args: onRow("viewId", (w) => rows.view(w)) },
  "views:moveView": {
    as: "alice",
    args: onRow(
      "viewId",
      (w) => rows.view(w),
      (w) => ({
        toScopeKey: `user:${w.members.alice}`,
      }),
    ),
  },

  "workspaces:createWorkspace": {
    as: "alice",
    identityOnly: true,
    args: () => ({
      name: "Mine",
      slug: `mine-${newLogicalId().slice(-12)}`,
      issuePrefix: "MIN",
      timezone: "UTC",
      displayName: "Me",
      firstTeam: { name: "Own", key: "OWN" },
    }),
    allowed: withFormer(
      everySignedIn({
        reason: "Identity-only: creates the caller's own new workspace and takes no existing id",
        writes: [
          "workspaces",
          "auditEvents",
          "members",
          "teams",
          "teamMembers",
          "statuses",
          "automationRules",
          "operations",
          "scopeSequences",
          "issueCounters",
          "docCounters",
          "workspaceQuotas",
          "workspaceStorage",
        ],
      }),
      keptOwn("a new workspace of their own", [
        "workspaces",
        "auditEvents",
        "members",
        "teams",
        "teamMembers",
        "statuses",
        "automationRules",
        "issueCounters",
        "docCounters",
        "workspaceQuotas",
        "workspaceStorage",
        ...OPS,
      ]),
    ),
  },
  "workspaces:updateWorkspace": {
    as: "olivia",
    args: (w) => ({ ...ws(w), name: "Renamed" }),
    allowed: smugglingOwn("an owner renames their workspace", [
      "workspaces",
      "auditEvents",
      "operations",
      "scopeSequences",
    ]),
  },
};

async function docComment(w: World) {
  const docId = await rows.doc(w);
  const { commentId } = (await w.as.alice.mutation(api.comments.addComment, {
    ...op(w),
    rootKind: "doc",
    rootId: docId,
    body: "Victim doc comment",
  })) as { commentId: string };
  return { docId, commentId };
}

export const DOC_ROOT_CASES: Record<string, PublicCase> = {
  "bodies:saveBody on a doc": {
    as: "alice",
    args: onRow("rootId", (w) => rows.doc(w), {
      rootKind: "doc",
      baseRev: 1,
      content: paragraphs("overwritten"),
    }),
  },
  "comments:addComment on a doc": {
    as: "alice",
    args: onRow("rootId", (w) => rows.doc(w), { rootKind: "doc", body: "Injected" }),
  },
  "comments:editComment on a doc": {
    as: "alice",
    args: async (w) => ({ ...op(w), commentId: (await docComment(w)).commentId, body: "Edited" }),
  },
  "comments:deleteComment on a doc": {
    as: "alice",
    args: async (w) => ({ ...op(w), commentId: (await docComment(w)).commentId }),
  },
  "attachments:generateUploadUrl on a doc": {
    as: "alice",
    args: async (w) => ({
      ...ws(w),
      rootKind: "doc",
      rootId: await rows.doc(w),
      size: 64,
      contentType: "image/png",
    }),
  },
  "attachments:finalize on a doc": {
    as: "alice",
    args: async (w) => {
      const rootId = await rows.doc(w);
      const { attachmentId } = await w.as.alice.mutation(api.attachments.generateUploadUrl, {
        ...ws(w),
        rootKind: "doc",
        rootId,
        size: 64,
        contentType: "image/png",
      });
      const bytes = new Uint8Array(64);
      bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const storageId = await w.t.run((ctx) => ctx.storage.store(new Blob([bytes])));
      return { ...ws(w), rootKind: "doc", rootId, attachmentId, storageId };
    },
  },
};
