import { PEOPLE_NOTICE_VERSION } from "@rumik/domain/people";
import { newLogicalId } from "@rumik/domain/scope";
import { api } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";
import { agentKeyPrefix, hashToken, newAgentKey } from "../convex/lib/tokens";
import { seedAgent } from "./agentHelpers";
import { issueCreateOp, paragraphs, rows } from "./crossTeamCases";
import type { World } from "./crossTeamWorld";
import { insertTeamMember } from "./helpers";

type Body = Record<string, unknown>;
type Scope = Doc<"agentKeys">["scopes"][number];

const ALL_SCOPES: Scope[] = [
  "read",
  "drafts:write",
  "publish",
  "lease",
  "workflow:write",
  "structure:write",
  "people:import",
];
const LEASE_TOKEN = "lease-token-0123456789abcdef012345";

export async function postAgent(w: World, route: string, key: string | null, body: Body) {
  const caller = key === null ? w.as.alice : w.t;
  const response = await caller.fetch(`/agent/v1/${route}`, {
    method: "POST",
    headers: key === null ? {} : { authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const json = (text === "" ? {} : JSON.parse(text)) as { error?: { code?: string } };
  return { status: response.status, code: json.error?.code, text };
}

async function addKey(
  w: World,
  agentId: string,
  fields: { teamIds: string[]; expiresAt?: number; revokedAt?: number },
) {
  const key = newAgentKey();
  const keyHash = await hashToken(key);
  await w.t.run((ctx) =>
    ctx.db.insert("agentKeys", {
      id: newLogicalId(),
      workspaceId: w.workspaceId,
      agentId,
      keyHash,
      keyPrefix: agentKeyPrefix(key),
      scopes: ALL_SCOPES,
      personalScope: false,
      peopleNoticeVersion: PEOPLE_NOTICE_VERSION,
      createdAt: Date.now(),
      ...fields,
    }),
  );
  return key;
}

type Delegator = "alice" | "olivia";

export type Legit = { agentId: string; key: string; delegator: Delegator };

export async function legitAgent(
  w: World,
  delegator: Delegator,
  options: { allTeams?: boolean } = {},
): Promise<Legit> {
  if (delegator === "alice") {
    await insertTeamMember(w.t, {
      id: newLogicalId(),
      workspaceId: w.workspaceId,
      teamId: w.teamB,
      memberId: w.members.alice,
      role: "member",
    });
  }
  const { agentId, key } = await seedAgent(w.t, {
    workspaceId: w.workspaceId,
    memberId: w.members[delegator],
    scopes: ALL_SCOPES,
    ...(options.allTeams === true ? {} : { teamIds: [w.teamA] }),
  });
  return { agentId, key, delegator };
}

async function newAgent(w: World, memberId: string, teamIds: string[], workspaceId?: string) {
  const { key } = await seedAgent(w.t, {
    workspaceId: workspaceId ?? w.workspaceId,
    memberId,
    scopes: ALL_SCOPES,
    teamIds,
  });
  return key;
}

const wesMemberId = (w: World) =>
  w.t.run(async (ctx) => {
    const member = await ctx.db
      .query("members")
      .withIndex("by_ws_scope", (q) => q.eq("workspaceId", w.otherWorkspaceId).eq("scopeKey", "ws"))
      .first();
    return member!.id;
  });

const otherWorkspaceKey = async (w: World) =>
  newAgent(w, await wesMemberId(w), [w.otherTeamId], w.otherWorkspaceId);

const UNAUTHENTICATED = ["UNAUTHENTICATED"];
const NO_ACCESS = ["FORBIDDEN", "NOT_FOUND", "ACCESS_LOST"];

export const KEY_ATTACKERS: Record<
  string,
  { codes: string[]; key: (w: World, legit: Legit) => Promise<string | null> }
> = {
  "no Authorization header": { codes: UNAUTHENTICATED, key: async () => null },
  "a well-formed unknown key": { codes: UNAUTHENTICATED, key: async () => newAgentKey() },
  "a revoked key of the same agent": {
    codes: UNAUTHENTICATED,
    key: (w, legit) => addKey(w, legit.agentId, { teamIds: [w.teamA], revokedAt: Date.now() }),
  },
  "an expired key of the same agent": {
    codes: UNAUTHENTICATED,
    key: (w, legit) =>
      addKey(w, legit.agentId, { teamIds: [w.teamA], expiresAt: Date.now() - 1000 }),
  },
  "a key of the same agent limited to team B": {
    codes: NO_ACCESS,
    key: (w, legit) => addKey(w, legit.agentId, { teamIds: [w.teamB] }),
  },
  "the legitimate key after its delegator left team A": {
    codes: NO_ACCESS,
    key: async (w, legit) => {
      await w.as.olivia.mutation(api.teams.removeTeamMember, {
        workspaceId: w.workspaceId,
        teamId: w.teamA,
        memberId: w.members[legit.delegator],
      });
      return legit.key;
    },
  },
  "a key claiming team A whose delegator is only in team B": {
    codes: NO_ACCESS,
    key: (w) => newAgent(w, w.members.teamBLead, [w.teamA, w.teamB]),
  },
  "a key of another workspace with every scope": {
    codes: NO_ACCESS,
    key: (w) => otherWorkspaceKey(w),
  },
  "a key whose delegator is suspended": {
    codes: ["MEMBER_REVOKED"],
    key: (w) => newAgent(w, w.members.suspended, [w.teamA]),
  },
};

export type RouteCase = {
  delegator: Delegator;
  allTeams?: boolean;
  // See docs/features/agents.md
  notAttackers?: string[];
  body: (w: World, legit: Legit) => Promise<Body>;
};

const op = () => ({ operationId: newLogicalId() });

async function issueKey(w: World, issueId?: string) {
  const id = issueId ?? (await rows.issue(w));
  return await w.t.run(async (ctx) => {
    const issue = await ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first();
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_logical_id", (q) => q.eq("id", issue!.workspaceId))
      .first();
    return `${workspace!.issuePrefix}-${issue!.number}`;
  });
}

async function docKey(w: World, docId: string) {
  return await w.t.run(async (ctx) => {
    const doc = await ctx.db
      .query("docs")
      .withIndex("by_logical_id", (q) => q.eq("id", docId))
      .first();
    return `DOC-${doc!.number}`;
  });
}

async function accepted(w: World, route: string, key: string, body: Body) {
  const result = await postAgent(w, route, key, body);
  if (result.status !== 200) throw new Error(`setup ${route} failed: ${result.text}`);
}

async function leasedIssue(w: World, legit: Legit) {
  const key = await issueKey(w);
  await accepted(w, "issues.start", legit.key, { key, ...op(), leaseToken: LEASE_TOKEN });
  return { key, ...op(), leaseToken: LEASE_TOKEN };
}

async function draftedChangeset(w: World, legit: Legit) {
  const changesetId = newLogicalId();
  await accepted(w, "drafts.create", legit.key, {
    ...op(),
    changesetId,
    op: issueCreateOp(w, newLogicalId()),
  });
  return changesetId;
}

async function draftedDoc(w: World, legit: Legit) {
  const docId = newLogicalId();
  await accepted(w, "docs.create", legit.key, { ...op(), docId, title: "Agent draft" });
  return await docKey(w, docId);
}

const importBody = async (w: World) => ({
  ...op(),
  teamKey: "TMA",
  importSource: "linear",
  issues: [
    {
      issueId: await rows.issue(w),
      externalId: newLogicalId(),
      identifier: "ENG-1",
      url: "https://linear.app/invented/issue/ENG-1",
      originalCreatedAt: 1,
      personExternalId: "user-1",
    },
  ],
  people: [{ externalId: "user-1", name: "Invented Person", email: "invented@example.invalid" }],
});

/** One imported person linked to an issue of team A. */
async function importedPerson(w: World, legit: Legit) {
  await accepted(w, "import.record", legit.key, await importBody(w));
  return await w.t.run(async (ctx) => (await ctx.db.query("importedPeople").first())!.id);
}

export const ROUTE_CASES: Record<string, RouteCase> = {
  "import.record": { delegator: "olivia", body: importBody },
  "import.assign": {
    delegator: "olivia",
    body: async (w, legit) => ({
      ...op(),
      teamKey: "TMA",
      personId: await importedPerson(w, legit),
      memberId: w.members.alice,
    }),
  },
  "import.forget": {
    delegator: "olivia",
    body: async (w, legit) => {
      await importedPerson(w, legit);
      return { ...op(), teamKey: "TMA" };
    },
  },
  "issues.start": {
    delegator: "alice",
    body: async (w) => ({ key: await issueKey(w), ...op(), leaseToken: LEASE_TOKEN }),
  },
  "issues.create": {
    delegator: "alice",
    body: async () => ({ ...op(), issueId: newLogicalId(), teamKey: "TMA", title: "By agent" }),
  },
  "drafts.create": {
    delegator: "alice",
    body: async (w) => ({
      ...op(),
      changesetId: newLogicalId(),
      op: issueCreateOp(w, newLogicalId()),
    }),
  },
  "drafts.publish": {
    delegator: "alice",
    body: async (w, legit) => ({ ...op(), changesetId: await draftedChangeset(w, legit) }),
  },
  "leases.renew": { delegator: "alice", body: leasedIssue },
  "leases.release": { delegator: "alice", body: leasedIssue },
  "comments.create": {
    delegator: "alice",
    body: async (w) => ({ key: await issueKey(w), ...op(), body: "From the agent" }),
  },
  "issues.update": {
    delegator: "alice",
    body: async (w) => ({ key: await issueKey(w), ...op(), patch: { title: "Renamed" } }),
  },
  "projects.create": {
    delegator: "alice",
    body: async () => ({ ...op(), teamKey: "TMA", name: "By agent" }),
  },
  "labels.create": {
    delegator: "olivia",
    body: async () => ({ ...op(), teamKey: "TMA", name: "By agent" }),
  },
  "teams.create": {
    delegator: "olivia",
    allTeams: true,
    notAttackers: ["the legitimate key after its delegator left team A"],
    body: async () => ({ ...op(), name: "By agent", key: "BYA" }),
  },
  "workflow.apply": {
    delegator: "olivia",
    body: async () => ({
      teamKey: "TMA",
      document: { statuses: [{ name: "Agent stage", category: "started" }] },
    }),
  },
  "docs.create": {
    delegator: "alice",
    body: async () => ({ ...op(), docId: newLogicalId(), teamKey: "TMA", title: "By agent" }),
  },
  "docs.update": {
    delegator: "alice",
    body: async (w) => ({
      key: await docKey(w, await rows.doc(w)),
      ...op(),
      patch: { title: "Renamed" },
    }),
  },
  "docs.publish": {
    delegator: "alice",
    body: async (w, legit) => ({
      key: await draftedDoc(w, legit),
      ...op(),
      teamKey: "TMA",
    }),
  },
};

export const AGENT_INTRUDERS = ["teamBKey", "otherWorkspaceKey"] as const;
export type AgentIntruder = (typeof AGENT_INTRUDERS)[number];

export async function agentIntruder(w: World, name: AgentIntruder) {
  const other = name === "otherWorkspaceKey";
  const teamId = other ? w.otherTeamId : w.teamB;
  const teamKey = other ? "THR" : "TMB";
  const key = other
    ? await otherWorkspaceKey(w)
    : await newAgent(w, w.members.teamBMember, [w.teamB]);
  return {
    key,
    teamId,
    teamKey,
    async issue() {
      const issueId = newLogicalId();
      await accepted(w, "issues.create", key, { ...op(), issueId, teamKey, title: "Own" });
      return await issueKey(w, issueId);
    },
  };
}
export type AgentIntruderCtx = Awaited<ReturnType<typeof agentIntruder>>;

type Call = { route: string; body: Body };

export type AgentVector = (w: World, me: AgentIntruderCtx) => Promise<Call & { next?: Call }>;

const createOwn =
  (patch: (w: World) => Promise<Body>): AgentVector =>
  async (w, me) => ({
    route: "issues.create",
    body: {
      ...op(),
      issueId: newLogicalId(),
      teamKey: me.teamKey,
      title: "Referencing team A",
      ...(await patch(w)),
    },
  });

const draftThenPublish =
  (opFor: (w: World, me: AgentIntruderCtx) => Promise<Body>): AgentVector =>
  async (w, me) => {
    const changesetId = newLogicalId();
    return {
      route: "drafts.create",
      body: { ...op(), changesetId, op: await opFor(w, me) },
      next: { route: "drafts.publish", body: { ...op(), changesetId } },
    };
  };

export const AGENT_VECTORS: Record<string, AgentVector> = {
  "create an issue reusing a team A issue id": createOwn(async (w) => ({
    issueId: await rows.issue(w),
  })),
  "create an issue under a team A parent": createOwn(async (w) => ({
    parentIssueId: await rows.issue(w),
  })),
  "create an issue with a team A status": createOwn(async (w) => ({
    statusId: await rows.status(w),
  })),
  "create an issue with a team A spec document": createOwn(async (w) => ({
    specDocId: await rows.doc(w),
  })),
  "move an own issue to a team A status": async (w, me) => ({
    route: "issues.update",
    body: { key: await me.issue(), ...op(), patch: { statusId: await rows.status(w) } },
  }),
  "reply to a team A comment from an own issue": async (w, me) => ({
    route: "comments.create",
    body: {
      key: await me.issue(),
      ...op(),
      body: "Reply",
      parentCommentId: (await rows.comment(w)).commentId,
    },
  }),
  "create a doc reusing a team A doc id": async (w, me) => ({
    route: "docs.create",
    body: { ...op(), docId: await rows.doc(w), teamKey: me.teamKey, title: "Collision" },
  }),
  "create a doc in the team A scope": async (w) => ({
    route: "docs.create",
    body: { ...op(), docId: newLogicalId(), scopeKey: w.scopeA, title: "Intruding" },
  }),
  "publish an own doc draft into the team A scope": async (w, me) => {
    const docId = newLogicalId();
    await accepted(w, "docs.create", me.key, { ...op(), docId, title: "Own draft" });
    return {
      route: "docs.publish",
      body: { key: await docKey(w, docId), ...op(), toScopeKey: w.scopeA },
    };
  },
  "draft an issue into team A, then publish": draftThenPublish(async (w) =>
    issueCreateOp(w, newLogicalId()),
  ),
  "draft an update of a team A issue, then publish": draftThenPublish(async (w, me) => ({
    opType: "update",
    targetKind: "issue",
    targetId: await rows.issue(w),
    targetScopeKey: `team:${me.teamId}`,
    baseRev: 1,
    patch: { title: "Overwritten" },
  })),
  "draft an update of a team A doc, then publish": draftThenPublish(async (w, me) => ({
    opType: "update",
    targetKind: "doc",
    targetId: await rows.doc(w),
    targetScopeKey: `team:${me.teamId}`,
    baseRev: 1,
    patch: { contentJson: JSON.stringify(paragraphs("overwritten")) },
  })),
};
