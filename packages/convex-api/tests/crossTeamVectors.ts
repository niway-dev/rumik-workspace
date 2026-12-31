import { newLogicalId } from "@rumik/domain/scope";
import { api } from "../convex/_generated/api";
import { issueCreateOp, paragraphs, rows, viewFilters } from "./crossTeamCases";
import type { World } from "./crossTeamWorld";

type Args = Record<string, unknown>;

export const VIEW_GRANT_TARGETS = [
  "docs:updateDoc",
  "docs:moveDoc",
  "docs:setDocEditMode",
  "docs:splitDoc",
  "docs:deleteDoc",
  "docs:restoreDoc",
  "docs:purgeDoc",
  "docs:archiveDoc",
  "docsCollab:enterOt",
  "docsCollab:submitSteps",
  "docsCollab:submitSnapshot",
  "docsCollab:mergeIncoming",
  "docsPresence:heartbeat",
  "changesets:saveDocDraft",
  "docGrants:grantToTeam",
  "bodies:saveBody on a doc",
  "comments:addComment on a doc",
  "attachments:generateUploadUrl on a doc",
  "attachments:finalize on a doc",
] as const;

export const INTRUDERS = ["teamBMember", "teamBLead", "otherOwner"] as const;
export type IntruderName = (typeof INTRUDERS)[number];

export function intruder(w: World, name: IntruderName) {
  const outside = name === "otherOwner";
  const teamId = outside ? w.otherTeamId : w.teamB;
  const workspaceId = outside ? w.otherWorkspaceId : w.workspaceId;
  const me = {
    name,
    caller: w.as[name],
    workspaceId,
    teamId,
    scopeKey: `team:${teamId}`,
    op: () => ({ workspaceId, operationId: newLogicalId() }),
    async issue() {
      const issueId = newLogicalId();
      await me.caller.mutation(api.issues.createIssue, {
        ...me.op(),
        issueId,
        teamId,
        title: "My own issue",
      });
      return issueId;
    },
    async doc(scopeKey = `team:${teamId}`) {
      const docId = newLogicalId();
      await me.caller.mutation(api.docs.createDocWithBody, {
        ...me.op(),
        bodyOperationId: newLogicalId(),
        docId,
        scopeKey,
        title: "My own doc",
        content: paragraphs("mine"),
      });
      return docId;
    },
    async folder() {
      const folderId = newLogicalId();
      await me.caller.mutation(api.docFolders.createDocFolder, {
        ...me.op(),
        folderId,
        scopeKey: me.scopeKey,
        name: "My own folder",
      });
      return folderId;
    },
    async changeset() {
      const changesetId = newLogicalId();
      await me.caller.mutation(api.changesets.createChangeset, {
        ...me.op(),
        changesetId,
        name: "My own changeset",
      });
      return changesetId;
    },
    async agent() {
      const { agentId } = await me.caller.mutation(api.agents.createAgent, {
        workspaceId,
        name: "My own agent",
      });
      return agentId;
    },
  };
  return me;
}
export type Intruder = ReturnType<typeof intruder>;

type Step = { fn: string; args: Args };

export type Vector = {
  call: (w: World, me: Intruder) => Promise<Step & { next?: Step }>;
  only?: readonly IntruderName[];
  lands?: Partial<Record<IntruderName, string>>;
};

const foreignSkipped =
  "A batch skips ids outside the caller's workspace; only the caller's own rows change";

const withRef =
  (patch: (w: World) => Promise<Args>): Vector["call"] =>
  async (w, me) => ({
    fn: "issues:createIssue",
    args: {
      ...me.op(),
      issueId: newLogicalId(),
      teamId: me.teamId,
      title: "Referencing team A",
      ...(await patch(w)),
    },
  });

const updateWith =
  (patch: (w: World) => Promise<Args>): Vector["call"] =>
  async (w, me) => ({
    fn: "issues:updateIssue",
    args: { ...me.op(), issueId: await me.issue(), patch: await patch(w) },
  });

const bulk =
  (fn: string, extra: Args = {}): Vector["call"] =>
  async (w, me) => ({
    fn,
    args: { ...me.op(), issueIds: [await me.issue(), await rows.issue(w)], ...extra },
  });

const throughOwnChangeset =
  (opFor: (w: World, me: Intruder) => Promise<Args>): Vector["call"] =>
  async (w, me) => {
    const changesetId = await me.changeset();
    return {
      fn: "changesets:appendChangesetOp",
      args: { ...me.op(), changesetId, op: await opFor(w, me) },
      next: { fn: "changesets:publishChangeset", args: { ...me.op(), changesetId } },
    };
  };

export const VECTORS: Record<string, Vector> = {
  "create an issue with a team A status": {
    call: withRef(async (w) => ({ statusId: await rows.status(w) })),
  },
  "create an issue with a team A label": {
    call: withRef(async (w) => ({ labelIds: [await rows.label(w)] })),
  },
  "create an issue in a team A project": {
    call: withRef(async (w) => ({ projectId: await rows.project(w) })),
  },
  "create a sub-issue under a team A issue": {
    call: withRef(async (w) => ({ parentIssueId: await rows.issue(w) })),
  },
  "create an issue linked to a team A spec doc": {
    call: withRef(async (w) => ({ specDocId: await rows.doc(w) })),
  },
  "create an issue reusing a team A issue id": {
    call: async (w, me) => ({
      fn: "issues:createIssue",
      args: { ...me.op(), issueId: await rows.issue(w), teamId: me.teamId, title: "Collision" },
    }),
  },
  "create an issue reusing a team A doc id": {
    call: async (w, me) => ({
      fn: "issues:createIssue",
      args: { ...me.op(), issueId: await rows.doc(w), teamId: me.teamId, title: "Collision" },
    }),
  },
  "give an own issue a team A status": {
    call: updateWith(async (w) => ({ statusId: await rows.status(w) })),
  },
  "give an own issue a team A label": {
    call: updateWith(async (w) => ({ labelIds: [await rows.label(w)] })),
  },
  "move an own issue into a team A project": {
    call: updateWith(async (w) => ({ projectId: await rows.project(w) })),
  },
  "move an own issue into team A": {
    call: async (w, me) => ({
      fn: "issues:moveIssue",
      args: { ...me.op(), issueId: await me.issue(), toTeamId: w.teamA },
    }),
  },
  "bulk update mixing an own and a team A issue": {
    call: bulk("issues:updateIssues", { patch: { priority: 1 } }),
    lands: { otherOwner: foreignSkipped },
  },
  "bulk archive mixing an own and a team A issue": {
    call: bulk("issues:archiveIssues"),
    lands: { otherOwner: foreignSkipped },
  },
  "bulk delete mixing an own and a team A issue": {
    call: bulk("issues:deleteIssues"),
    lands: { otherOwner: foreignSkipped },
  },
  "create a doc in a team A folder": {
    call: async (w, me) => ({
      fn: "docs:createDoc",
      args: {
        ...me.op(),
        docId: newLogicalId(),
        scopeKey: me.scopeKey,
        folderId: await rows.folder(w),
        title: "Planted",
      },
    }),
  },
  "create a doc reusing a team A doc id": {
    call: async (w, me) => ({
      fn: "docs:createDocWithBody",
      args: {
        ...me.op(),
        bodyOperationId: newLogicalId(),
        docId: await rows.doc(w),
        scopeKey: me.scopeKey,
        title: "Collision",
        content: paragraphs("collision"),
      },
    }),
  },
  "create a doc reusing a team A issue id": {
    call: async (w, me) => ({
      fn: "docs:createDoc",
      args: {
        ...me.op(),
        docId: await rows.issue(w),
        scopeKey: me.scopeKey,
        title: "Collision",
      },
    }),
  },
  "move an own doc into the team A scope": {
    call: async (w, me) => ({
      fn: "docs:moveDoc",
      args: { ...me.op(), docId: await me.doc(), toScopeKey: w.scopeA },
    }),
  },
  "move an own doc into a team A folder": {
    call: async (w, me) => ({
      fn: "docs:moveDoc",
      args: { ...me.op(), docId: await me.doc(), folderId: await rows.folder(w) },
    }),
  },
  "publish an own draft to team A": {
    call: async (w, me) => ({
      fn: "docs:publishDoc",
      args: {
        ...me.op(),
        docId: await me.doc(await ownUserScope(w, me)),
        toScopeKey: w.scopeA,
      },
    }),
  },
  "publish an own draft into a team A folder": {
    call: async (w, me) => ({
      fn: "docs:publishDoc",
      args: {
        ...me.op(),
        docId: await me.doc(await ownUserScope(w, me)),
        toScopeKey: me.scopeKey,
        folderId: await rows.folder(w),
      },
    }),
  },
  "nest an own folder under a team A folder": {
    call: async (w, me) => ({
      fn: "docFolders:updateDocFolder",
      args: { ...me.op(), folderId: await me.folder(), parentFolderId: await rows.folder(w) },
    }),
  },
  "create a folder under a team A folder": {
    call: async (w, me) => ({
      fn: "docFolders:createDocFolder",
      args: {
        ...me.op(),
        folderId: newLogicalId(),
        scopeKey: me.scopeKey,
        parentFolderId: await rows.folder(w),
        name: "Planted",
      },
    }),
  },
  "grant an own team access to a team A doc": {
    call: async (w, me) => ({
      fn: "docGrants:grantToTeam",
      args: {
        ...me.op(),
        grantId: newLogicalId(),
        docId: await rows.doc(w),
        granteeTeamId: me.teamId,
        role: "edit",
      },
    }),
  },
  "reply on an own issue to a team A comment": {
    call: async (w, me) => ({
      fn: "comments:addComment",
      args: {
        ...me.op(),
        rootKind: "issue",
        rootId: await me.issue(),
        parentCommentId: (await rows.comment(w)).commentId,
        body: "Reply",
      },
    }),
  },
  "upload against a team A issue while naming the own team": {
    call: async (w, me) => ({
      fn: "attachments:generateUploadUrl",
      args: {
        workspaceId: me.workspaceId,
        teamId: me.teamId,
        rootKind: "issue",
        rootId: await rows.issue(w),
        size: 64,
        contentType: "image/png",
      },
    }),
  },
  "move an own view into the team A scope": {
    call: async (w, me) => {
      const viewId = newLogicalId();
      await me.caller.mutation(api.views.createView, {
        ...me.op(),
        viewId,
        scopeKey: me.scopeKey,
        name: "Mine",
        filters: { v: 1, teams: [me.teamId] },
        display: { layout: "list", groupBy: "none", orderBy: "manual" },
      });
      return { fn: "views:moveView", args: { ...me.op(), viewId, toScopeKey: w.scopeA } };
    },
  },
  "create a note reusing a team A member's note id": {
    call: async (w, me) => ({
      fn: "notes:createNote",
      args: { ...me.op(), noteId: await rows.note(w), title: "Collision", mode: "quick" },
    }),
  },
  "create a changeset reusing a team A member's changeset id": {
    call: async (w, me) => ({
      fn: "changesets:createChangeset",
      args: { ...me.op(), changesetId: await rows.changesetWithOp(w), name: "Collision" },
    }),
  },
  "create a view reusing a team A view id": {
    call: async (w, me) => ({
      fn: "views:createView",
      args: {
        ...me.op(),
        viewId: await rows.view(w),
        scopeKey: me.scopeKey,
        name: "Collision",
        filters: { ...viewFilters(w, me.scopeKey), teams: [me.teamId] },
        display: { layout: "list", groupBy: "none", orderBy: "manual" },
      },
    }),
  },
  "give an own rule a team A status": {
    only: ["teamBLead", "otherOwner"],
    call: async (w, me) => ({
      fn: "github:createRule",
      args: {
        workspaceId: me.workspaceId,
        teamId: me.teamId,
        trigger: "all_closing_merged",
        action: { kind: "set_status", statusId: await rows.status(w) },
        position: 700,
      },
    }),
  },
  "give an own agent key team A": {
    call: async (w, me) => ({
      fn: "agents:mintAgentKey",
      args: {
        workspaceId: me.workspaceId,
        agentId: await me.agent(),
        scopes: ["read", "publish"],
        teamIds: [w.teamA],
      },
    }),
  },
  "own changeset: create an issue in team A": {
    call: throughOwnChangeset(async (w) => issueCreateOp(w, newLogicalId())),
  },
  "own changeset: update a team A issue": {
    call: throughOwnChangeset(async (w, me) => ({
      opType: "update",
      targetKind: "issue",
      targetId: await rows.issue(w),
      targetScopeKey: me.scopeKey,
      baseRev: 1,
      patch: { title: "Overwritten" },
    })),
  },
  "own changeset: claim the own scope but name team A in the patch": {
    call: throughOwnChangeset(async (w, me) => {
      const issueId = newLogicalId();
      return {
        ...issueCreateOp(w, issueId),
        targetScopeKey: me.scopeKey,
      };
    }),
  },
  "own changeset: update a team A doc": {
    call: throughOwnChangeset(async (w, me) => ({
      opType: "update",
      targetKind: "doc",
      targetId: await rows.doc(w),
      targetScopeKey: me.scopeKey,
      baseRev: 1,
      patch: { contentJson: JSON.stringify(paragraphs("overwritten")) },
    })),
  },
  "draft over a team A doc": {
    call: async (w, me) => ({
      fn: "changesets:saveDocDraft",
      args: {
        ...me.op(),
        changesetId: newLogicalId(),
        docId: await rows.doc(w),
        baseRev: 1,
        contentJson: JSON.stringify(paragraphs("overwritten")),
      },
    }),
  },
};

async function ownUserScope(w: World, me: Intruder) {
  const memberId = await w.t.run(async (ctx) => {
    const members = await ctx.db.query("members").collect();
    const email =
      me.name === "otherOwner"
        ? "wes@example.com"
        : me.name === "teamBLead"
          ? "erin@example.com"
          : "dave@example.com";
    return members.find((m) => m.email === email && m.workspaceId === me.workspaceId)!.id;
  });
  return `user:${memberId}`;
}
