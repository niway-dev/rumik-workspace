import { register } from "@convex-dev/better-auth/test";
import { AUDIT_ACTIONS, AUDIT_RETENTION_MS, type AuditAction } from "@rumik/domain/audit";
import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";
import { AUDIT_PRUNE_BATCH_SIZE } from "../convex/auditRetention";
import { hashToken } from "../convex/lib/tokens";
import { PURGE_STEPS } from "../convex/lib/workspacePurge";
import { listAuditEvents } from "../convex/model/auditLog";
import { runAsAgent, seedAgent } from "./agentHelpers";
import {
  insertMember,
  insertWorkspace,
  identityFor,
  newTest,
  seedWorkspace,
  type TestConvex,
} from "./helpers";
import { browser, totpFrom, wrongCode } from "./twoStepHelpers";

type AuditRow = Doc<"auditEvents">;

const allEvents = (t: TestConvex) => t.run((ctx) => ctx.db.query("auditEvents").collect());
const eventsOf = async (t: TestConvex, action: AuditAction) =>
  (await allEvents(t)).filter((event) => event.action === action);
const idsOf = (rows: AuditRow[]) => new Set(rows.map((row) => row._id));

async function addedBy(
  t: TestConvex,
  action: AuditAction,
  run: () => Promise<unknown>,
): Promise<AuditRow[]> {
  const before = idsOf(await eventsOf(t, action));
  await run();
  return (await eventsOf(t, action)).filter((event) => !before.has(event._id));
}

const OPS_SECRET = "ops-secret-".padEnd(40, "x");

function opsCall(t: TestConvex, name: string, body: unknown) {
  return t.fetch(`/ops/v1/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OPS_SECRET}` },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("security log: workspace and access changes", () => {
  it("writes one event with actor, workspace and target for every governance action", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const olivia = t.withIdentity(s.olivia.identity);
    const alice = t.withIdentity(s.alice.identity);
    const bob = t.withIdentity(s.bob.identity);
    const ownerActor = { kind: "member", id: s.olivia.memberId };

    const workspaceCreated = (await eventsOf(t, "workspace.created")).filter(
      (event) => event.workspaceId === s.workspaceId,
    );
    expect(workspaceCreated).toHaveLength(1);
    expect(workspaceCreated[0]).toMatchObject({
      workspaceId: s.workspaceId,
      action: "workspace.created",
      actor: ownerActor,
      target: { kind: "workspace", id: s.workspaceId },
      outcome: "success",
    });

    const renamed = await addedBy(t, "workspace.settings_updated", () =>
      olivia.mutation(api.workspaces.updateWorkspace, { ...w, name: "Renamed Studio" }),
    );
    expect(renamed).toHaveLength(1);
    expect(renamed[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor: ownerActor,
      target: { kind: "workspace", id: s.workspaceId },
      outcome: "success",
    });

    const roleChanged = await addedBy(t, "member.role_changed", () =>
      olivia.mutation(api.members.updateMemberRole, {
        ...w,
        memberId: s.alice.memberId,
        role: "admin",
      }),
    );
    expect(roleChanged).toHaveLength(1);
    expect(roleChanged[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor: ownerActor,
      target: { kind: "member", id: s.alice.memberId },
      metadata: {
        memberId: s.alice.memberId,
        roleBefore: "member",
        roleAfter: "admin",
      },
    });

    const suspended = await addedBy(t, "member.suspended", () =>
      olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId }),
    );
    expect(suspended).toHaveLength(1);
    expect(suspended[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "member", id: s.bob.memberId },
      metadata: { memberId: s.bob.memberId },
    });

    const reactivated = await addedBy(t, "member.reactivated", () =>
      olivia.mutation(api.members.reactivateMember, { ...w, memberId: s.bob.memberId }),
    );
    expect(reactivated).toHaveLength(1);
    expect(reactivated[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "member", id: s.bob.memberId },
    });

    let invitation: { invitationId: string; token: string };
    const invitationCreated = await addedBy(t, "invitation.created", async () => {
      invitation = await olivia.mutation(api.invitations.createInvitation, {
        ...w,
        email: "invitee@example.com",
        role: "member",
        teamIds: [s.teamA],
      });
    });
    expect(invitationCreated).toHaveLength(1);
    expect(invitationCreated[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor: ownerActor,
      target: { kind: "invitation", id: invitation!.invitationId },
      metadata: { invitationId: invitation!.invitationId, teamIds: [s.teamA], roleAfter: "member" },
    });

    const inviteeIdentity = identityFor("invitee@example.com");
    const invitee = t.withIdentity(inviteeIdentity);
    const accepted = await addedBy(t, "invitation.accepted", () =>
      invitee.mutation(api.invitations.acceptInvitation, { token: invitation!.token }),
    );
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({
      workspaceId: s.workspaceId,
      target: { kind: "invitation", id: invitation!.invitationId },
      outcome: "success",
    });
    expect(accepted[0]!.actor.kind).toBe("member");
    expect(accepted[0]!.actor.id).not.toBe(ownerActor.id);

    const inviteeMemberId = accepted[0]!.metadata!.memberId!;
    const removed = await addedBy(t, "member.removed", () =>
      olivia.mutation(api.members.removeMember, { ...w, memberId: inviteeMemberId }),
    );
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "member", id: inviteeMemberId },
      metadata: { memberId: inviteeMemberId },
    });

    let secondInvitationId = "";
    await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "revoked@example.com",
      role: "member",
      teamIds: [],
    });
    secondInvitationId = (await t.run((ctx) => ctx.db.query("invitations").collect())).find(
      (row) => row.email === "revoked@example.com",
    )!.id;
    const revoked = await addedBy(t, "invitation.revoked", () =>
      olivia.mutation(api.invitations.revokeInvitation, {
        ...w,
        invitationId: secondInvitationId,
      }),
    );
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "invitation", id: secondInvitationId },
      outcome: "success",
    });

    const teamCreated = (await eventsOf(t, "team.created")).filter(
      (event) => event.metadata?.teamId === s.teamB,
    );
    expect(teamCreated).toHaveLength(1);
    expect(teamCreated[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "team", id: s.teamB },
      metadata: { teamId: s.teamB },
    });

    const memberAdded = (await eventsOf(t, "team.member_added")).filter(
      (event) =>
        event.metadata?.teamId === s.teamA && event.metadata?.memberId === s.alice.memberId,
    );
    expect(memberAdded).toHaveLength(1);
    expect(memberAdded[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "team", id: s.teamA },
      metadata: { teamId: s.teamA, memberId: s.alice.memberId, teamRoleAfter: "member" },
    });

    const roleSet = await addedBy(t, "team.member_role_changed", () =>
      olivia.mutation(api.teams.setTeamMemberRole, {
        ...w,
        teamId: s.teamA,
        memberId: s.bob.memberId,
        role: "lead",
      }),
    );
    expect(roleSet).toHaveLength(1);
    expect(roleSet[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "team", id: s.teamA },
      metadata: {
        teamId: s.teamA,
        memberId: s.bob.memberId,
        teamRoleBefore: "member",
        teamRoleAfter: "lead",
      },
    });

    const memberRemoved = await addedBy(t, "team.member_removed", () =>
      olivia.mutation(api.teams.removeTeamMember, {
        ...w,
        teamId: s.teamA,
        memberId: s.bob.memberId,
      }),
    );
    expect(memberRemoved).toHaveLength(1);
    expect(memberRemoved[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "team", id: s.teamA },
      metadata: { teamId: s.teamA, memberId: s.bob.memberId },
    });

    const readded = await addedBy(t, "team.member_added", () =>
      olivia.mutation(api.teams.addTeamMember, {
        ...w,
        teamId: s.teamA,
        memberId: s.bob.memberId,
      }),
    );
    expect(readded).toHaveLength(1);
    expect(readded[0]?.metadata).not.toHaveProperty("teamRoleBefore");
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.bob.memberId,
    });

    const requestApproved = await alice.mutation(api.joinRequests.requestToJoinTeam, {
      ...w,
      teamId: s.teamB,
    });
    const approved = await addedBy(t, "join_request.approved", () =>
      olivia.mutation(api.joinRequests.decideJoinRequest, {
        ...w,
        requestId: requestApproved.requestId,
        approve: true,
      }),
    );
    expect(approved).toHaveLength(1);
    expect(approved[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "join_request", id: requestApproved.requestId },
      metadata: { teamId: s.teamB, memberId: s.alice.memberId },
    });

    const requestDeclined = await bob.mutation(api.joinRequests.requestToJoinTeam, {
      ...w,
      teamId: s.teamA,
    });
    const declined = await addedBy(t, "join_request.declined", () =>
      olivia.mutation(api.joinRequests.decideJoinRequest, {
        ...w,
        requestId: requestDeclined.requestId,
        approve: false,
      }),
    );
    expect(declined).toHaveLength(1);
    expect(declined[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "join_request", id: requestDeclined.requestId },
      metadata: { teamId: s.teamA, memberId: s.bob.memberId },
    });

    let agentId = "";
    const agentCreated = await addedBy(t, "agent.created", async () => {
      agentId = (await olivia.mutation(api.agents.createAgent, { ...w, name: "Builder Agent" }))
        .agentId;
    });
    expect(agentCreated).toHaveLength(1);
    expect(agentCreated[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "agent", id: agentId },
      metadata: { agentId },
    });

    let key: { keyId: string; key: string };
    const keyMinted = await addedBy(t, "agent.key_minted", async () => {
      key = await olivia.mutation(api.agents.mintAgentKey, {
        ...w,
        agentId,
        label: "ci-label",
        scopes: ["read", "drafts:write"],
      });
    });
    expect(keyMinted).toHaveLength(1);
    expect(keyMinted[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "agent_key", id: key!.keyId },
      metadata: { agentId, keyId: key!.keyId, keyScopes: ["read", "drafts:write"] },
    });

    const keyRevoked = await addedBy(t, "agent.key_revoked", () =>
      olivia.mutation(api.agents.revokeAgentKey, { ...w, agentId, keyId: key!.keyId }),
    );
    expect(keyRevoked).toHaveLength(1);
    expect(keyRevoked[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "agent_key", id: key!.keyId },
      metadata: { agentId, keyId: key!.keyId },
    });

    const agentArchived = await addedBy(t, "agent.archived", () =>
      olivia.mutation(api.agents.archiveAgent, { ...w, agentId }),
    );
    expect(agentArchived).toHaveLength(1);
    expect(agentArchived[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "agent", id: agentId },
      metadata: { agentId },
    });

    const docId = newLogicalId();
    await olivia.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `team:${s.teamA}`,
      title: "Secret Plan",
    });
    const grantId = newLogicalId();
    const shared = await addedBy(t, "doc_grant.shared", () =>
      olivia.mutation(api.docGrants.grantToTeam, {
        ...w,
        operationId: newLogicalId(),
        grantId,
        docId,
        granteeTeamId: s.teamB,
        role: "view",
      }),
    );
    expect(shared).toHaveLength(1);
    expect(shared[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "doc_grant", id: grantId },
      metadata: {
        docId,
        granteeTeamId: s.teamB,
        grantRoleAfter: "view",
        scopeKeys: [`team:${s.teamA}`, `team:${s.teamB}`],
      },
    });

    const sharedRevoked = await addedBy(t, "doc_grant.revoked", () =>
      olivia.mutation(api.docGrants.revokeDocGrant, {
        ...w,
        docId,
        granteeTeamId: s.teamB,
      }),
    );
    expect(sharedRevoked).toHaveLength(1);
    expect(sharedRevoked[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "doc_grant", id: grantId },
      metadata: { docId, granteeTeamId: s.teamB, count: 1, grantRoleBefore: "view" },
    });

    const stored = JSON.stringify(await allEvents(t));
    for (const forbidden of [
      "Rumik Studio",
      "Renamed Studio",
      "Team A",
      "Team B",
      "Alice",
      "Bob",
      "Carol",
      "Invitee",
      "invitee@example.com",
      "revoked@example.com",
      "Builder Agent",
      "ci-label",
      key!.key,
      invitation!.token,
      "Secret Plan",
    ]) {
      expect(stored, forbidden).not.toContain(forbidden);
    }
  });
});

describe("security log: GitHub, operator and account actions", () => {
  it("records GitHub installation, repository and rule changes", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const olivia = t.withIdentity(s.olivia.identity);
    const ownerActor = { kind: "member", id: s.olivia.memberId };

    const installationLogicalId = newLogicalId();
    const repoId = "4242";
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("githubInstallations", {
        id: installationLogicalId,
        workspaceId: s.workspaceId,
        provider: "github",
        installationId: "2002",
        accountLogin: "acme",
        accountType: "Organization",
        status: "active",
        installedByMemberId: s.olivia.memberId,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("installationRepos", {
        workspaceId: s.workspaceId,
        installationLogicalId,
        repoExternalId: repoId,
        repoFullName: "acme/api",
        defaultBranch: "main",
        isPrivate: true,
        syncedAt: now,
      });
    });

    let repoLinkId = "";
    const linked = await addedBy(t, "github.repo_linked", async () => {
      repoLinkId = (
        await olivia.mutation(api.github.linkRepo, {
          ...w,
          teamId: s.teamA,
          repoExternalId: repoId,
        })
      ).repoLinkId;
    });
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor: ownerActor,
      target: { kind: "repo_link", id: repoLinkId },
      metadata: { teamId: s.teamA, repoLinkId, repoExternalId: repoId },
    });

    const unlinked = await addedBy(t, "github.repo_unlinked", () =>
      olivia.mutation(api.github.unlinkRepo, { ...w, repoLinkId }),
    );
    expect(unlinked).toHaveLength(1);
    expect(unlinked[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "repo_link", id: repoLinkId },
      metadata: { teamId: s.teamA, repoLinkId },
    });

    let ruleId = "";
    const ruleCreated = await addedBy(t, "github.rule_created", async () => {
      ruleId = (
        await olivia.mutation(api.github.createRule, {
          ...w,
          teamId: s.teamA,
          trigger: "all_draft",
          action: { kind: "no_action" },
        })
      ).ruleId;
    });
    expect(ruleCreated).toHaveLength(1);
    expect(ruleCreated[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "rule", id: ruleId },
      metadata: { teamId: s.teamA, ruleId },
    });

    const ruleUpdated = await addedBy(t, "github.rule_updated", () =>
      olivia.mutation(api.github.updateRule, {
        ...w,
        ruleId,
        patch: { enabled: false },
      }),
    );
    expect(ruleUpdated).toHaveLength(1);
    expect(ruleUpdated[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "rule", id: ruleId },
      metadata: { teamId: s.teamA, ruleId },
    });

    const ruleArchived = await addedBy(t, "github.rule_archived", () =>
      olivia.mutation(api.github.archiveRule, { ...w, ruleId }),
    );
    expect(ruleArchived).toHaveLength(1);
    expect(ruleArchived[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "rule", id: ruleId },
      metadata: { teamId: s.teamA, ruleId },
    });

    const state = "a".repeat(43);
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("githubOAuthStates", {
        stateHash: await hashToken(state),
        kind: "install",
        workspaceId: s.workspaceId,
        memberId: s.olivia.memberId,
        userId: s.olivia.identity.tokenIdentifier,
        returnPath: "/w/rumik/settings/security-log",
        pendingResult: {
          installationId: "1001",
          accountLogin: "acme",
          accountType: "Organization",
        },
        callbackCompletedAt: now,
        expiresAt: now + 60_000,
      });
    });
    const connected = await addedBy(t, "github.installation_connected", () =>
      olivia.mutation(api.github.confirmFlow, { ...w, state }),
    );
    expect(connected).toHaveLength(1);
    expect(connected[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor: ownerActor,
      target: { kind: "github_installation", id: connected[0]!.target!.id },
      metadata: { installationId: "1001" },
    });

    const disconnected = await addedBy(t, "github.installation_disconnected", () =>
      olivia.mutation(api.github.disconnectInstallation, {
        ...w,
        installationId: "1001",
      }),
    );
    expect(disconnected).toHaveLength(1);
    expect(disconnected[0]).toMatchObject({
      actor: ownerActor,
      target: { kind: "github_installation", id: connected[0]!.target!.id },
      metadata: { installationId: "1001" },
    });
  });

  it("records the four operator routes and keeps workspace-less events out of a workspace", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const operatorActor = { kind: "operator", id: "unknown" };

    const approved = await addedBy(t, "operator.allowlist_approved", () =>
      opsCall(t, "allowlist.approve", { emails: ["ops@example.com"] }),
    );
    expect(approved).toHaveLength(1);
    expect(approved[0]).toMatchObject({
      actor: operatorActor,
      target: { kind: "allowlist", id: "allowlist" },
      metadata: { count: 1 },
      outcome: "success",
    });
    expect(approved[0]!.workspaceId).toBeUndefined();

    const repeated = await addedBy(t, "operator.allowlist_approved", () =>
      opsCall(t, "allowlist.approve", { emails: ["ops@example.com"] }),
    );
    expect(repeated).toEqual([]);

    const read = await addedBy(t, "operator.allowlist_status_read", () =>
      opsCall(t, "allowlist.status", { emails: ["ops@example.com"] }),
    );
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({
      actor: operatorActor,
      target: { kind: "allowlist", id: "allowlist" },
      metadata: { count: 1 },
    });
    expect(read[0]!.workspaceId).toBeUndefined();

    const revoked = await addedBy(t, "operator.allowlist_revoked", () =>
      opsCall(t, "allowlist.revoke", { email: "ops@example.com" }),
    );
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({
      actor: operatorActor,
      target: { kind: "allowlist", id: "allowlist" },
      metadata: { count: 1 },
    });
    expect(revoked[0]!.workspaceId).toBeUndefined();

    const overridden = await addedBy(t, "operator.quota_overridden", () =>
      opsCall(t, "quotas.override", { workspaceSlug: "rumik", maxIssues: 7 }),
    );
    expect(overridden).toHaveLength(1);
    expect(overridden[0]).toMatchObject({
      workspaceId: s.workspaceId,
      actor: operatorActor,
      target: { kind: "workspace", id: s.workspaceId },
      outcome: "success",
    });

    const sameQuota = await addedBy(t, "operator.quota_overridden", () =>
      opsCall(t, "quotas.override", { workspaceSlug: "rumik", maxIssues: 7 }),
    );
    expect(sameQuota).toEqual([]);

    const page = await olivia.query(api.auditLog.listAuditEvents, {
      workspaceId: s.workspaceId,
    });
    expect(page.page.some((event) => event.action.startsWith("operator."))).toBe(true);
    expect(page.page.some((event) => event.action.startsWith("operator.allowlist"))).toBe(false);
    const operatorView = await t.query(internal.auditLog.listAuditEventsForOperator, {});
    expect(operatorView.page.some((event) => event.action === "operator.allowlist_approved")).toBe(
      true,
    );
  });

  it("records account sign-in, reset and verification events without a workspace", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const t = newTest();
    register(t);
    const ORIGIN = "http://localhost:3004";
    const email = "account@example.com";
    const password = "correct horse battery";

    const signUp = await t.fetch("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password, name: "Account" }),
    });
    expect(signUp.status).toBe(200);
    const links = () => log.mock.calls.map((call) => String(call[0])).join("\n");
    const verificationUrl = /https?:\/\/\S+verify-email\S+/.exec(links())?.[0];
    expect(verificationUrl).toBeDefined();
    const verifyUrl = new URL(verificationUrl!);
    await t.fetch(`${verifyUrl.pathname}${verifyUrl.search}`, {
      method: "GET",
      headers: { origin: ORIGIN },
    });

    const verified = await eventsOf(t, "account.email_verified");
    expect(verified).toHaveLength(1);
    expect(verified[0]).toMatchObject({
      actor: { kind: "user", id: verified[0]!.actor.id },
      target: { kind: "account", id: verified[0]!.actor.id },
      outcome: "success",
    });
    expect(verified[0]!.actor.id).not.toBe("unknown");
    const userId = verified[0]!.actor.id;

    const signIn = (address: string, pass: string) =>
      t.fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ email: address, password: pass }),
      });

    const success = await signIn(email, password);
    expect(success.status).toBe(200);
    const signedIn = await eventsOf(t, "account.signed_in");
    expect(signedIn).toHaveLength(1);
    expect(signedIn[0]).toMatchObject({
      actor: { kind: "user", id: userId },
      target: { kind: "account", id: userId },
      outcome: "success",
    });

    const wrongPassword = await signIn(email, "wrong password");
    expect(wrongPassword.status).toBe(401);
    const failed = await eventsOf(t, "account.sign_in_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      actor: { kind: "user", id: userId },
      target: { kind: "account", id: userId },
      outcome: "failure",
    });

    const unknown = await signIn("nobody@example.com", "whatever");
    expect(unknown.status).toBe(401);
    const failedToo = await eventsOf(t, "account.sign_in_failed");
    expect(failedToo).toHaveLength(2);
    expect(failedToo.find((event) => event._id !== failed[0]!._id)).toMatchObject({
      actor: { kind: "user", id: "unknown" },
      target: { kind: "account", id: "unknown" },
      outcome: "failure",
    });
    expect(await eventsOf(t, "account.signed_in")).toHaveLength(1);

    const requested = await t.fetch("/api/auth/request-password-reset", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email }),
    });
    expect(requested.status).toBe(200);
    const resetRequested = await eventsOf(t, "account.password_reset_requested");
    expect(resetRequested).toHaveLength(1);
    expect(resetRequested[0]).toMatchObject({
      actor: { kind: "user", id: userId },
      target: { kind: "account", id: userId },
      outcome: "success",
    });

    const resetLog = log.mock.calls
      .map((call) => String(call[0]))
      .find((line) => line.includes("password reset link"));
    expect(resetLog).toBeDefined();
    const token = /\/reset-password\/([^/?#\s]+)/.exec(resetLog!)![1]!;
    const completed = await t.fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ newPassword: "new correct horse battery", token }),
    });
    expect(completed.status).toBe(200);
    const resetCompleted = await eventsOf(t, "account.password_reset_completed");
    expect(resetCompleted).toHaveLength(1);
    expect(resetCompleted[0]).toMatchObject({
      actor: { kind: "user", id: userId },
      target: { kind: "account", id: userId },
      outcome: "success",
    });

    const accountEvents = await allEvents(t);
    expect(new Set(accountEvents.map((event) => event.action))).toEqual(
      new Set([
        "account.email_verified",
        "account.signed_in",
        "account.sign_in_failed",
        "account.password_reset_requested",
        "account.password_reset_completed",
      ]),
    );
    for (const event of accountEvents) expect(event.workspaceId).toBeUndefined();
    const serialized = JSON.stringify(accountEvents);
    for (const forbidden of [email, "nobody@example.com", password, "new correct horse battery"]) {
      expect(serialized).not.toContain(forbidden);
    }

    const s = await seedWorkspace(t);
    const page = await t
      .withIdentity(s.olivia.identity)
      .query(api.auditLog.listAuditEvents, { workspaceId: s.workspaceId });
    expect(page.page.some((event) => event.action.startsWith("account."))).toBe(false);
    const operatorView = await t.query(internal.auditLog.listAuditEventsForOperator, {});
    expect(operatorView.page.some((event) => event.action === "account.signed_in")).toBe(true);
  });
});

describe("security log: permissions, refusals and idempotence", () => {
  it("refuses plain members and agents, and scopes admins to their own workspace", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const olivia = t.withIdentity(s.olivia.identity);
    const carol = t.withIdentity(s.carol.identity);
    const alice = t.withIdentity(s.alice.identity);

    const ownerPage = await olivia.query(api.auditLog.listAuditEvents, w);
    expect(ownerPage.page.length).toBeGreaterThan(0);
    const adminPage = await carol.query(api.auditLog.listAuditEvents, w);
    expect(adminPage.page.length).toBeGreaterThan(0);

    await expect(alice.query(api.auditLog.listAuditEvents, w)).rejects.toMatchObject({
      data: { code: "FORBIDDEN" },
    });

    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.carol.memberId,
      scopes: ["workflow:write"],
    });
    const agentOutcome = await runAsAgent(t, keyHash, async (ctx) => {
      try {
        await listAuditEvents(ctx as never, ctx.access, { cursor: null });
        return "did not throw";
      } catch (error) {
        return (error as { data?: unknown }).data;
      }
    });
    expect(agentOutcome).toMatchObject({ code: "FORBIDDEN", reason: "agent" });

    const otherIdentity = identityFor("other-admin@example.com");
    const other = t.withIdentity(otherIdentity);
    const created = await other.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Other",
      firstTeam: { name: "Core", key: "CORE" },
    });
    await expect(
      other.query(api.auditLog.listAuditEvents, { workspaceId: s.workspaceId }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    const otherPage = await other.query(api.auditLog.listAuditEvents, {
      workspaceId: created.workspaceId,
    });
    expect(otherPage.page.length).toBeGreaterThan(0);
    expect(
      otherPage.page.every(
        (event) =>
          event.action === "workspace.created" &&
          event.target?.kind === "workspace" &&
          event.target.id === created.workspaceId,
      ),
    ).toBe(true);
  });

  it("leaves no event on refused mutations and nothing on idempotent no-ops", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const olivia = t.withIdentity(s.olivia.identity);
    const alice = t.withIdentity(s.alice.identity);
    const before = (await allEvents(t)).length;

    await expect(
      alice.mutation(api.workspaces.updateWorkspace, { ...w, name: "Nope" }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(
      alice.mutation(api.members.updateMemberRole, {
        ...w,
        memberId: s.alice.memberId,
        role: "admin",
      }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(
      alice.mutation(api.teams.createTeam, { ...w, name: "Nope", key: "NOPE" }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(await allEvents(t)).toHaveLength(before);

    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: s.alice.memberId,
      role: "member",
    });
    expect(await allEvents(t)).toHaveLength(before);

    const suspended = await addedBy(t, "member.suspended", () =>
      olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId }),
    );
    expect(suspended).toHaveLength(1);
    const suspendedAgain = await addedBy(t, "member.suspended", () =>
      olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId }),
    );
    expect(suspendedAgain).toEqual([]);

    const createdInvite = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "once@example.com",
      role: "member",
      teamIds: [],
    });
    await olivia.mutation(api.invitations.revokeInvitation, {
      ...w,
      invitationId: createdInvite.invitationId,
    });
    const revokedAgain = await addedBy(t, "invitation.revoked", () =>
      olivia.mutation(api.invitations.revokeInvitation, {
        ...w,
        invitationId: createdInvite.invitationId,
      }),
    );
    expect(revokedAgain).toEqual([]);

    const { agentId } = await olivia.mutation(api.agents.createAgent, {
      ...w,
      name: "Once",
    });
    const archived = await addedBy(t, "agent.archived", () =>
      olivia.mutation(api.agents.archiveAgent, { ...w, agentId }),
    );
    expect(archived).toHaveLength(1);
    const archivedAgain = await addedBy(t, "agent.archived", () =>
      olivia.mutation(api.agents.archiveAgent, { ...w, agentId }),
    );
    expect(archivedAgain).toEqual([]);
  });

  it("keeps the 400-day retention boundary", async () => {
    const now = new Date("2026-12-31T12:00:00Z").getTime();
    vi.spyOn(Date, "now").mockReturnValue(now);
    const cutoff = now - AUDIT_RETENTION_MS;
    const t = newTest();
    for (const at of [cutoff - 1000, cutoff + 1000]) {
      await t.run((ctx) =>
        ctx.db.insert("auditEvents", {
          at,
          action: "account.signed_in",
          actor: { kind: "user", id: "u" },
          outcome: "success",
        }),
      );
    }
    const pruned = await t.mutation(internal.auditRetention.pruneAuditEvents, {});
    expect(pruned).toEqual({ deleted: 1, more: false });
    expect((await allEvents(t)).map((event) => event.at)).toEqual([cutoff + 1000]);
  });

  it("drains older events in resumable batches", async () => {
    const now = new Date("2026-12-31T12:00:00Z").getTime();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const cutoff = now - AUDIT_RETENTION_MS;
    const t = newTest();
    for (let i = 0; i < AUDIT_PRUNE_BATCH_SIZE + 1; i += 1) {
      await t.run((ctx) =>
        ctx.db.insert("auditEvents", {
          at: cutoff - 1000,
          action: "account.signed_in",
          actor: { kind: "user", id: "u" },
          outcome: "success",
        }),
      );
    }
    const first = await t.mutation(internal.auditRetention.pruneAuditEvents, {});
    expect(first).toEqual({ deleted: AUDIT_PRUNE_BATCH_SIZE, more: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await allEvents(t)).toEqual([]);
  });
});

describe("security log: action coverage", () => {
  it("has tests that write every action of the closed union", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const olivia = t.withIdentity(s.olivia.identity);

    await olivia.mutation(api.workspaces.updateWorkspace, { ...w, name: "Covered" });
    const fresh = await insertMember(t, {
      id: newLogicalId(),
      workspaceId: s.workspaceId,
      userId: "test|fresh@example.com",
      email: "fresh@example.com",
      displayName: "Fresh",
      role: "member",
    });
    await olivia.mutation(api.members.updateMemberRole, {
      ...w,
      memberId: fresh.id,
      role: "admin",
    });
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: fresh.id });
    await olivia.mutation(api.members.reactivateMember, { ...w, memberId: fresh.id });
    await olivia.mutation(api.members.removeMember, { ...w, memberId: fresh.id });

    const invite = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "new@example.com",
      role: "member",
      teamIds: [],
    });
    await t
      .withIdentity(identityFor("new@example.com"))
      .mutation(api.invitations.acceptInvitation, { token: invite.token });
    const invite2 = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "gone@example.com",
      role: "member",
      teamIds: [],
    });
    await olivia.mutation(api.invitations.revokeInvitation, {
      ...w,
      invitationId: invite2.invitationId,
    });

    await olivia.mutation(api.teams.createTeam, { ...w, name: "Team C", key: "TMC" });
    await olivia
      .mutation(api.teams.addTeamMember, {
        ...w,
        teamId: s.teamA,
        memberId: s.bob.memberId,
      })
      .catch(() => undefined);
    const teamC = await t.run((ctx) =>
      ctx.db
        .query("teams")
        .withIndex("by_ws_key", (q) => q.eq("workspaceId", s.workspaceId).eq("key", "TMC"))
        .first(),
    );
    const teamCId = teamC!.id;
    await olivia.mutation(api.teams.setTeamMemberRole, {
      ...w,
      teamId: teamCId,
      memberId: s.olivia.memberId,
      role: "member",
    });
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: teamCId,
      memberId: s.olivia.memberId,
    });

    const joinApproved = await t
      .withIdentity(s.carol.identity)
      .mutation(api.joinRequests.requestToJoinTeam, { ...w, teamId: s.teamA });
    await olivia.mutation(api.joinRequests.decideJoinRequest, {
      ...w,
      requestId: joinApproved.requestId,
      approve: true,
    });
    const joinDeclined = await t
      .withIdentity(s.bob.identity)
      .mutation(api.joinRequests.requestToJoinTeam, { ...w, teamId: teamCId });
    await olivia.mutation(api.joinRequests.decideJoinRequest, {
      ...w,
      requestId: joinDeclined.requestId,
      approve: false,
    });

    const { agentId } = await olivia.mutation(api.agents.createAgent, { ...w, name: "Covered" });
    const minted = await olivia.mutation(api.agents.mintAgentKey, {
      ...w,
      agentId,
      scopes: ["read"],
    });
    await olivia.mutation(api.agents.revokeAgentKey, {
      ...w,
      agentId,
      keyId: minted.keyId,
    });
    await olivia.mutation(api.agents.archiveAgent, { ...w, agentId });

    const docId = newLogicalId();
    await olivia.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `team:${s.teamA}`,
      title: "Covered doc",
    });
    await olivia.mutation(api.docGrants.grantToTeam, {
      ...w,
      operationId: newLogicalId(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId: s.teamB,
      role: "view",
    });
    await olivia.mutation(api.docGrants.revokeDocGrant, {
      ...w,
      docId,
      granteeTeamId: s.teamB,
    });

    const installationLogicalId = newLogicalId();
    const repoId = "5151";
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("githubInstallations", {
        id: installationLogicalId,
        workspaceId: s.workspaceId,
        provider: "github",
        installationId: "3003",
        accountLogin: "acme",
        accountType: "Organization",
        status: "active",
        installedByMemberId: s.olivia.memberId,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("installationRepos", {
        workspaceId: s.workspaceId,
        installationLogicalId,
        repoExternalId: repoId,
        repoFullName: "acme/api",
        defaultBranch: "main",
        isPrivate: true,
        syncedAt: now,
      });
    });
    const { repoLinkId } = await olivia.mutation(api.github.linkRepo, {
      ...w,
      teamId: teamCId,
      repoExternalId: repoId,
    });
    await olivia.mutation(api.github.unlinkRepo, { ...w, repoLinkId });
    const { ruleId } = await olivia.mutation(api.github.createRule, {
      ...w,
      teamId: teamCId,
      trigger: "all_draft",
      action: { kind: "no_action" },
    });
    await olivia.mutation(api.github.updateRule, {
      ...w,
      ruleId,
      patch: { enabled: false },
    });
    await olivia.mutation(api.github.archiveRule, { ...w, ruleId });

    const state = "b".repeat(43);
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("githubOAuthStates", {
        stateHash: await hashToken(state),
        kind: "install",
        workspaceId: s.workspaceId,
        memberId: s.olivia.memberId,
        userId: s.olivia.identity.tokenIdentifier,
        returnPath: "/w/rumik/settings/security-log",
        pendingResult: {
          installationId: "1001",
          accountLogin: "acme",
          accountType: "Organization",
        },
        callbackCompletedAt: now,
        expiresAt: now + 60_000,
      });
    });
    await olivia.mutation(api.github.confirmFlow, { ...w, state });
    await olivia.mutation(api.github.disconnectInstallation, {
      ...w,
      installationId: "1001",
    });

    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    await opsCall(t, "allowlist.approve", { emails: ["covered@example.com"] });
    await opsCall(t, "allowlist.status", { emails: ["covered@example.com"] });
    await opsCall(t, "allowlist.revoke", { email: "covered@example.com" });
    await opsCall(t, "quotas.override", { workspaceSlug: "rumik", maxIssues: 9 });

    const confirm = { slug: "rumik", confirmSlug: "rumik" };
    await t.action(internal.workspaceExport.exportWorkspace, confirm);
    await t.action(internal.workspaceDeletion.requestWorkspaceDeletion, confirm);
    await t.action(internal.workspaceDeletion.cancelWorkspaceDeletion, confirm);
    const goneId = newLogicalId();
    await insertWorkspace(t, {
      id: goneId,
      slug: "gone",
      deletion: { requestedAt: 0, purgeAfter: 1, purgingAt: 1 },
    });
    await t.mutation(internal.workspaceDeletion.purgeBatch, {
      workspaceId: goneId,
      position: { step: PURGE_STEPS.length },
    });

    const workspaceActions = new Set((await allEvents(t)).map((event) => event.action));

    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("CONVEX_SITE_URL", "https://invented-deployment.convex.site");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const authTest = newTest();
    register(authTest);
    const ORIGIN = "http://localhost:3004";
    const email = "cover@example.com";
    const password = "correct horse battery";
    expect(
      (
        await authTest.fetch("/api/auth/sign-up/email", {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN },
          body: JSON.stringify({ email, password, name: "Cover" }),
        })
      ).status,
    ).toBe(200);
    const verify = /https?:\/\/\S+verify-email\S+/.exec(
      log.mock.calls.map((call) => String(call[0])).join("\n"),
    )?.[0];
    const verifyUrl = new URL(verify!);
    await authTest.fetch(`${verifyUrl.pathname}${verifyUrl.search}`, {
      method: "GET",
      headers: { origin: ORIGIN },
    });
    await authTest.fetch("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password }),
    });
    await authTest.fetch("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email: "unknown@example.com", password: "wrong" }),
    });
    await authTest.fetch("/api/auth/request-password-reset", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email }),
    });
    const resetLog = log.mock.calls
      .map((call) => String(call[0]))
      .find((line) => line.includes("password reset link"));
    const token = /\/reset-password\/([^/?#\s]+)/.exec(resetLog!)![1]!;
    await authTest.fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ newPassword: "new correct horse battery", token }),
    });
    const newPassword = "new correct horse battery";
    const owner = browser(authTest, "198.51.100.200");
    await owner.signIn(email, newPassword);
    const enable = await owner.post("/two-factor/enable", { password: newPassword });
    const { totpURI, backupCodes } = (await enable.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    await owner.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) });
    const visitor = browser(authTest);
    await visitor.signIn(email, newPassword);
    await visitor.post("/two-factor/verify-totp", { code: wrongCode(await totpFrom(totpURI)) });
    await visitor.post("/two-factor/verify-backup-code", { code: backupCodes[0] });
    await owner.post("/two-factor/generate-backup-codes", { password: newPassword });
    await owner.post("/two-factor/disable", { password: newPassword });
    const account = { email, confirmEmail: email };
    await authTest.action(internal.accountExport.exportAccount, account);
    await authTest.action(internal.importedPeople.exportByEmail, { email });
    await authTest.action(internal.importedPeople.eraseByEmail, account);
    vi.useFakeTimers();
    await authTest.action(internal.accountDeletion.deleteAccount, account);
    await authTest.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    const actions = new Set([
      ...workspaceActions,
      ...(await allEvents(authTest)).map((event) => event.action),
    ]);
    expect([...actions].sort()).toEqual([...AUDIT_ACTIONS].sort());
  });
});
