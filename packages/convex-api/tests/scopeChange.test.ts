import { newLogicalId, OPERATION_KINDS } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { ROOT_KINDS } from "../convex/lib/rootKinds";
import { feedSetup } from "./feed";
import { identityFor } from "./helpers";

/** Fields a client needs to build a row from its `create` operation alone. */
const REQUIRED_CREATE_FIELDS: Record<string, string[]> = {
  team: ["name", "key", "updatedAt"],
  teamMember: ["teamId", "memberId", "role", "updatedAt"],
  member: ["displayName", "role", "status"],
  status: ["teamId", "name", "category", "position"],
  label: ["name", "color"],
  project: ["name", "state"],
  issue: ["teamId", "title", "statusId", "number", "priority"],
  changeset: ["status"],
};

describe("rootKinds and operations", () => {
  it("every operation names a registered root", async () => {
    const x = await feedSetup();
    const { t, s, w, as, olivia } = x;
    const alice = as(s.alice);
    const carol = as(s.carol);
    const id = () => newLogicalId();

    await olivia.mutation(api.workspaces.updateWorkspace, { ...w, name: "Renamed" });
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });

    const { token } = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "new@x.test",
      role: "member",
      teamIds: [s.teamA],
    });
    await t
      .withIdentity(identityFor("new@x.test"))
      .mutation(api.invitations.acceptInvitation, { token });

    const { requestId } = await carol.mutation(api.joinRequests.requestToJoinTeam, {
      ...w,
      teamId: s.teamB,
    });
    await olivia.mutation(api.joinRequests.decideJoinRequest, { ...w, requestId, approve: true });

    await olivia.mutation(api.teams.updateTeam, { ...w, teamId: s.teamA, name: "Team A2" });
    await olivia.mutation(api.teams.setTeamMemberRole, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
      role: "lead",
    });
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
    });

    const status = await olivia.mutation(api.statuses.createStatus, {
      ...w,
      operationId: id(),
      teamId: s.teamB,
      name: "Extra",
      category: "started",
    });
    await olivia.mutation(api.statuses.updateStatus, {
      ...w,
      operationId: id(),
      statusId: status.statusId,
      name: "Extra 2",
    });
    await olivia.mutation(api.labels.createLabel, {
      ...w,
      operationId: id(),
      scopeKey: "ws",
      name: "l",
      color: "#000000",
    });
    await olivia.mutation(api.projects.createProject, {
      ...w,
      operationId: id(),
      scopeKey: "ws",
      name: "p",
    });

    const issueId = id();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: id(),
      issueId,
      teamId: s.teamA,
      title: "i",
    });
    await olivia.mutation(api.issues.updateIssue, {
      ...w,
      operationId: id(),
      issueId,
      patch: { title: "j" },
    });
    const archived = id();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: id(),
      issueId: archived,
      teamId: s.teamA,
      title: "to archive",
    });
    await olivia.mutation(api.issues.archiveIssue, { ...w, operationId: id(), issueId: archived });

    const changesetId = id();
    await olivia.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: id(),
      changesetId,
      name: "c",
    });
    const targetId = id();
    await olivia.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId: id(),
      changesetId,
      op: {
        opType: "create",
        targetKind: "issue",
        targetId,
        targetScopeKey: `team:${s.teamA}`,
        patch: { issueId: targetId, teamId: s.teamA, title: "from changeset" },
      },
    });
    await olivia.mutation(api.changesets.publishChangeset, {
      ...w,
      operationId: id(),
      changesetId,
    });

    await olivia.mutation(api.issues.moveIssue, {
      ...w,
      operationId: id(),
      issueId,
      toTeamId: s.teamB,
    });
    void alice;

    const ops = await t.run((ctx) => ctx.db.query("operations").collect());
    const rootKinds = Object.keys(ROOT_KINDS);
    expect(ops.length).toBeGreaterThan(30);
    for (const op of ops) {
      expect(rootKinds, `${op.kind} ${op.entityKind}`).toContain(op.rootKind);
      expect(typeof op.rootRev, `${op.kind} ${op.rootKind} has no rootRev`).toBe("number");
      expect(OPERATION_KINDS as readonly string[]).toContain(op.kind);
      // A create carries the full logical row, never less (and never a private member field).
      if (op.kind === "create") {
        expect(op.patch, `${op.rootKind} create`).toMatchObject({
          id: op.entityId,
          workspaceId: s.workspaceId,
          scopeKey: op.scopeKey,
          rev: 1,
        });
        expect(op.patch).toHaveProperty("createdAt");
        expect(op.patch).toHaveProperty("createdBy");
      }
      // No email address and no user id (`test|<email>` in these fixtures), whatever the domain.
      expect(JSON.stringify(op.patch), `${op.rootKind} ${op.kind} leaks`).not.toMatch(/@|test\|/);
      if (op.kind === "create") {
        const required = REQUIRED_CREATE_FIELDS[op.rootKind] ?? [];
        for (const field of required) {
          expect(op.patch, `${op.rootKind} create lacks ${field}`).toHaveProperty(field);
        }
      }
    }
    // Every kind of root this workflow touches is covered by at least one operation.
    const seen = new Set(ops.map((op) => op.rootKind));
    for (const kind of [
      "member",
      "team",
      "teamMember",
      "status",
      "label",
      "project",
      "issue",
      "changeset",
      "workspace",
    ]) {
      expect([...seen], kind).toContain(kind);
    }
    expect(ops.filter((op) => op.kind === "exit")).toHaveLength(1);
    expect(ops.filter((op) => op.kind === "enter")).toHaveLength(1);
  });
});
