// One representative scenario per row of `ROLE_CAPABILITIES`, run through the model entry points
// (the guard's scopes and the governance operations the screens call). The table is the copy the
// Workspace page shows; this test fails when it disagrees with what the server enforces. It is not
// an exhaustive cell-by-cell proof of every rule.
import { describe, expect, it } from "vitest";
import {
  CAPABILITY_ROLES,
  ROLE_CAPABILITIES,
  type CapabilityRole,
  type RoleCapability,
} from "@rumik/domain/access";
import { newLogicalId } from "@rumik/domain/scope";
import { api } from "../convex/_generated/api";
import { computeAgentAccess, computeAuth, type Access } from "../convex/lib/guard";
import type { WriteCtx } from "../convex/model/shared";
import { createDocForAgent } from "../convex/model/agentDocs";
import { createInvitation } from "../convex/model/invitations";
import { suspendMember, updateMemberRole } from "../convex/model/members";
import { startInstallation } from "../convex/model/github";
import { createStatus } from "../convex/model/statuses";
import { addTeamMember, removeTeamMember } from "../convex/model/teams";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { insertMember, newTest, seedWorkspace } from "./helpers";

type Place = "inside" | "outside";
const RETURN_PATH = "/w/rumik/settings";

/** `true` when the call passes the guard: it succeeds, or fails with one of `pastGuard`. */
async function allowed(run: () => Promise<unknown>, pastGuard: string[] = []): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    const code = (error as { data?: { code?: string } }).data?.code;
    if (code === "FORBIDDEN") return false;
    if (code !== undefined && pastGuard.includes(code)) return true;
    throw error;
  }
}

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  // Alice leads team A; Carol (admin) joins A as a plain member; team C has no member at all.
  await olivia.mutation(api.teams.setTeamMemberRole, {
    ...w,
    teamId: s.teamA,
    memberId: s.alice.memberId,
    role: "lead",
  });
  await olivia.mutation(api.teams.addTeamMember, {
    ...w,
    teamId: s.teamA,
    memberId: s.carol.memberId,
  });
  await olivia.mutation(api.teams.createTeam, { ...w, name: "Team C", key: "TMC" });
  const teamC = await t.run(async (ctx) => {
    const team = await ctx.db
      .query("teams")
      .withIndex("by_ws_key", (q) => q.eq("workspaceId", s.workspaceId).eq("key", "TMC"))
      .first();
    return team!.id;
  });
  await olivia.mutation(api.teams.removeTeamMember, {
    ...w,
    teamId: teamC,
    memberId: s.olivia.memberId,
  });
  const agent = await seedAgent(t, { workspaceId: s.workspaceId, memberId: s.bob.memberId });

  const people = {
    owner: s.olivia,
    admin: s.carol,
    member: s.bob,
    lead: s.alice,
  };
  const teamOf = (place: Place) => (place === "inside" ? s.teamA : teamC);
  let fresh = 0;
  /** A new active member the probes can act on, so one probe never changes another's target. */
  const freshMember = async (role: "member" | "owner" = "member") => {
    fresh += 1;
    const row = await insertMember(t, {
      id: newLogicalId(),
      workspaceId: s.workspaceId,
      userId: `test|fresh${fresh}@example.com`,
      email: `fresh${fresh}@example.com`,
      displayName: `Fresh ${fresh}`,
      role,
    });
    return row.id;
  };

  /** The scopes the guard grants, as arrays (a `Set` cannot leave `t.run`). */
  const accessOf = (role: CapabilityRole): Promise<{ readable: string[]; writable: string[] }> =>
    t.run(async (ctx) => {
      const access =
        role === "agent"
          ? await computeAgentAccess(ctx.db, agent.keyHash, Date.now())
          : await computeAuth(
              ctx.db,
              { tokenIdentifier: people[role].identity.tokenIdentifier, email: "x", name: null },
              s.workspaceId,
            );
      return { readable: [...access.readableScopes], writable: [...access.writableScopes] };
    });
  /** The `api` caller of a human role. */
  const as = (role: Exclude<CapabilityRole, "agent">) => t.withIdentity(people[role].identity);
  /** Runs a model function as the agent: the same guard ctx an agent route builds. */
  const asAgent = <R>(fn: (ctx: WriteCtx, access: Access) => Promise<R>) =>
    runAsAgent(t, agent.keyHash, (ctx) => fn(ctx as unknown as WriteCtx, ctx.access));

  const selfOf = (role: CapabilityRole) =>
    role === "agent" ? s.bob.memberId : people[role].memberId;
  const someoneElse = (role: CapabilityRole) =>
    selfOf(role) === s.alice.memberId ? s.bob.memberId : s.alice.memberId;

  return {
    t,
    w,
    teamOf,
    freshMember,
    accessOf,
    as,
    asAgent,
    selfOf,
    someoneElse,
  };
}

type Env = Awaited<ReturnType<typeof setup>>;

/** One scenario: does `role` pass the guard at `place`? `places` lists where it makes sense to ask. */
type Scenario = {
  places: Place[];
  probe: (env: Env, role: CapabilityRole, place: Place) => Promise<boolean>;
};

const scopeProbe = (kind: "readable" | "writable"): Scenario => ({
  places: ["inside", "outside"],
  probe: async (env, role, place) => {
    const access = await env.accessOf(role);
    const scopes = kind === "readable" ? access.readable : access.writable;
    return scopes.includes(`team:${env.teamOf(place)}`);
  },
});

const SCENARIOS: Record<string, Scenario> = {
  "read-team-work": scopeProbe("readable"),
  "write-in-team": scopeProbe("writable"),
  "change-team-config": {
    places: ["inside", "outside"],
    probe: async (env, role, place) => {
      const input = {
        operationId: newLogicalId(),
        teamId: env.teamOf(place),
        name: `Status ${newLogicalId()}`,
        category: "started" as const,
      };
      return role === "agent"
        ? allowed(() => env.asAgent((ctx, access) => createStatus(ctx, access, input)))
        : allowed(() => env.as(role).mutation(api.statuses.createStatus, { ...env.w, ...input }));
    },
  },
  "manage-team-members": {
    places: ["inside", "outside"],
    probe: async (env, role, place) => {
      const input = { teamId: env.teamOf(place), memberId: await env.freshMember() };
      return role === "agent"
        ? allowed(() => env.asAgent((ctx, access) => addTeamMember(ctx, access, input)))
        : allowed(() => env.as(role).mutation(api.teams.addTeamMember, { ...env.w, ...input }));
    },
  },
  "leave-team": {
    places: ["inside"],
    probe: async (env, role, place) => {
      const input = { teamId: env.teamOf(place), memberId: env.selfOf(role) };
      return role === "agent"
        ? allowed(() => env.asAgent((ctx, access) => removeTeamMember(ctx, access, input)))
        : allowed(() => env.as(role).mutation(api.teams.removeTeamMember, { ...env.w, ...input }));
    },
  },
  invite: {
    places: ["inside"],
    probe: async (env, role) => {
      const input = {
        email: `new-${newLogicalId()}@example.com`,
        role: "member" as const,
        teamIds: [],
      };
      return role === "agent"
        ? allowed(() => env.asAgent((ctx, access) => createInvitation(ctx, access, input)))
        : allowed(() =>
            env.as(role).mutation(api.invitations.createInvitation, { ...env.w, ...input }),
          );
    },
  },
  "suspend-remove-members": {
    places: ["inside"],
    probe: async (env, role) => {
      const input = { memberId: await env.freshMember() };
      return role === "agent"
        ? allowed(() => env.asAgent((ctx, access) => suspendMember(ctx, access, input)))
        : allowed(() => env.as(role).mutation(api.members.suspendMember, { ...env.w, ...input }));
    },
  },
  "act-on-owner": {
    places: ["inside"],
    probe: async (env, role) => {
      // A second owner exists (Olivia), so the target is never the last one.
      const input = { memberId: await env.freshMember("owner") };
      return role === "agent"
        ? allowed(() => env.asAgent((ctx, access) => suspendMember(ctx, access, input)))
        : allowed(() => env.as(role).mutation(api.members.suspendMember, { ...env.w, ...input }));
    },
  },
  "change-roles": {
    places: ["inside"],
    probe: async (env, role) => {
      const input = { memberId: await env.freshMember(), role: "admin" as const };
      return role === "agent"
        ? allowed(() => env.asAgent((ctx, access) => updateMemberRole(ctx, access, input)))
        : allowed(() =>
            env.as(role).mutation(api.members.updateMemberRole, { ...env.w, ...input }),
          );
    },
  },
  "connect-github": {
    places: ["inside"],
    probe: async (env, role) =>
      // Past the owner check the call stops at "the GitHub App is not set up", which is VALIDATION.
      role === "agent"
        ? allowed(
            () =>
              env.asAgent((ctx, access) =>
                startInstallation(ctx as never, access, { returnPath: RETURN_PATH }),
              ),
            ["VALIDATION"],
          )
        : allowed(
            () =>
              env
                .as(role)
                .mutation(api.github.startInstallation, { ...env.w, returnPath: RETURN_PATH }),
            ["VALIDATION"],
          ),
  },
  "read-private": {
    places: ["inside"],
    probe: async (env, role) =>
      (await env.accessOf(role)).readable.includes(`user:${env.someoneElse(role)}`),
  },
  "use-own-private": {
    places: ["inside"],
    // An agent writes only drafts it creates, so its probe creates one and checks where it lands.
    probe: async (env, role) =>
      role === "agent"
        ? (
            await env.asAgent((ctx, access) =>
              createDocForAgent(ctx, access, {
                operationId: newLogicalId(),
                docId: newLogicalId(),
                title: "Agent draft",
              }),
            )
          ).draft
        : (await env.accessOf(role)).writable.includes(`user:${env.selfOf(role)}`),
  },
};

describe("ROLE_CAPABILITIES", () => {
  it("has one scenario per row and no scenario without a row", () => {
    expect(Object.keys(SCENARIOS).sort()).toEqual(ROLE_CAPABILITIES.map((row) => row.id).sort());
  });

  it("act-on-owner lets an owner suspend directly and requires demoting before removing", async () => {
    const row = ROLE_CAPABILITIES.find((entry) => entry.id === "act-on-owner")!;
    expect(row.cells.owner).toEqual({
      can: true,
      condition: "never the last owner; change role before removing",
    });

    const env = await setup();
    const otherOwnerId = await env.freshMember("owner");
    await expect(
      env.as("owner").mutation(api.members.removeMember, { ...env.w, memberId: otherOwnerId }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT", reason: "demoteFirst" } });
    await env
      .as("owner")
      .mutation(api.members.updateMemberRole, { ...env.w, memberId: otherOwnerId, role: "admin" });
    await env.as("owner").mutation(api.members.removeMember, { ...env.w, memberId: otherOwnerId });
  });

  it.each(ROLE_CAPABILITIES.map((row): [string, RoleCapability] => [row.id, row]))(
    "%s matches what the server enforces",
    async (_id, row) => {
      const scenario = SCENARIOS[row.id]!;
      for (const role of CAPABILITY_ROLES) {
        const cell = row.cells[role];
        // A fresh workspace per cell: a probe may change the rows the next one reads.
        const results: Partial<Record<Place, boolean>> = {};
        for (const place of scenario.places) {
          const env = await setup();
          results[place] = await scenario.probe(env, role, place);
        }
        expect(results.inside, `${row.id} / ${role}: the table says ${cell.can}`).toBe(cell.can);
        // A cell without a condition holds wherever it is asked; one that differs must say when.
        if (results.outside !== undefined && results.outside !== results.inside) {
          expect(
            cell.can && cell.condition,
            `${row.id} / ${role} differs by team and needs a condition`,
          ).toBeTruthy();
        }
      }
    },
    120_000,
  );
});
