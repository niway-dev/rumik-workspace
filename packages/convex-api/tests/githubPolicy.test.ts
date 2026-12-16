import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { buildGuardedCtx } from "../convex/lib/guard";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

type Seeded = Awaited<ReturnType<typeof seedWorkspace>>;
type Person = Seeded["olivia"];

/** null when `run` succeeds; otherwise the app error code (a bare `Error` is `"BARE"`). */
async function codeOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? "BARE";
  }
}

const NOW = 1_700_000_000_000;
const SYSTEM = { kind: "system", id: "system" } as const;

const installation = (workspaceId: string, installationId = "1001") => ({
  id: newLogicalId(),
  workspaceId,
  provider: "github" as const,
  installationId,
  accountLogin: "niway-dev",
  accountType: "Organization" as const,
  status: "active" as const,
  installedByMemberId: newLogicalId(),
  createdAt: NOW,
  updatedAt: NOW,
});

const repoLink = (workspaceId: string, teamId: string) => ({
  id: newLogicalId(),
  workspaceId,
  teamId,
  installationLogicalId: newLogicalId(),
  provider: "github" as const,
  repoExternalId: "42",
  repoFullName: "niway-dev/rumik",
  defaultBranch: "main",
  createdBy: SYSTEM,
  createdAt: NOW,
  updatedAt: NOW,
});

const rule = (workspaceId: string, teamId: string) => ({
  id: newLogicalId(),
  workspaceId,
  teamId,
  provider: "github" as const,
  trigger: "any_open" as const,
  action: { kind: "no_action" as const },
  position: 0,
  enabled: true,
  createdBy: SYSTEM,
  createdAt: NOW,
  updatedAt: NOW,
});

const prLink = (workspaceId: string, rootId: string) => ({
  id: newLogicalId(),
  workspaceId,
  rootKind: "issue" as const,
  rootId,
  provider: "github" as const,
  externalId: "9001",
  repoExternalId: "42",
  repoFullName: "niway-dev/rumik",
  number: 7,
  url: "https://github.com/niway-dev/rumik/pull/7",
  title: "Fix it",
  state: "open" as const,
  reviewState: "none" as const,
  targetBranch: "main",
  isClosing: true,
  isFork: false,
  authorExternalId: "5",
  authorLogin: "octocat",
  trusted: true,
  externalUpdatedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
});

/** `fn` runs with the guarded ctx (the `ctx.db` rules) of `person` in the seeded workspace. */
async function as<T>(
  t: TestConvex,
  s: Seeded,
  person: Person,
  fn: (g: Awaited<ReturnType<typeof buildGuardedCtx>>) => Promise<T>,
): Promise<T> {
  const identity = {
    tokenIdentifier: person.identity.tokenIdentifier,
    email: person.identity.email,
    name: null,
  };
  return await t.run(async (ctx) => fn(await buildGuardedCtx(ctx, identity, s.workspaceId)));
}

describe("GitHub tables: ctx.db policy (Layer 9b.1)", () => {
  it("githubInstallations: only an owner writes, any member of the workspace reads", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const row = installation(s.workspaceId);

    expect(
      await as(t, s, s.carol, (g) => codeOf(() => g.db.insert("githubInstallations", row))),
    ).toBe("FORBIDDEN");
    expect(
      await as(t, s, s.alice, (g) => codeOf(() => g.db.insert("githubInstallations", row))),
    ).toBe("FORBIDDEN");
    const inserted = await as(t, s, s.olivia, (g) => g.db.insert("githubInstallations", row));
    expect(inserted).toBeTruthy();

    const seen = await as(t, s, s.alice, (g) => g.db.query("githubInstallations").collect());
    expect(seen.map((r) => r.installationId)).toEqual(["1001"]);
    expect(
      await as(t, s, s.carol, (g) => codeOf(() => g.db.patch(inserted, { status: "suspended" }))),
    ).toBe("FORBIDDEN");
    expect(
      await as(t, s, s.olivia, (g) => codeOf(() => g.db.patch(inserted, { status: "suspended" }))),
    ).toBeNull();
  });

  it("githubInstallations: a row of another workspace is invisible", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    await t.run((ctx) =>
      ctx.db.insert("githubInstallations", installation(newLogicalId(), "2002")),
    );
    const seen = await as(t, s, s.olivia, (g) => g.db.query("githubInstallations").collect());
    expect(seen).toEqual([]);
  });

  it("repoLinks and automationRules: an admin or the team's lead writes, others do not", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    // Olivia owns the workspace and leads teams A and B; Carol is an admin in no team.
    for (const person of [s.olivia, s.carol]) {
      expect(
        await as(t, s, person, (g) =>
          codeOf(() => g.db.insert("repoLinks", repoLink(s.workspaceId, s.teamA))),
        ),
      ).toBeNull();
      expect(
        await as(t, s, person, (g) =>
          codeOf(() => g.db.insert("automationRules", rule(s.workspaceId, s.teamB))),
        ),
      ).toBeNull();
    }
    for (const person of [s.alice, s.bob]) {
      expect(
        await as(t, s, person, (g) =>
          codeOf(() => g.db.insert("repoLinks", repoLink(s.workspaceId, s.teamA))),
        ),
      ).toBe("FORBIDDEN");
      expect(
        await as(t, s, person, (g) =>
          codeOf(() => g.db.insert("automationRules", rule(s.workspaceId, s.teamA))),
        ),
      ).toBe("FORBIDDEN");
    }
  });

  it("repoLinks and automationRules: a non-admin team lead writes and patches only their own team's rows", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    // Bob becomes the lead of team A; he is a plain member of the workspace and of team B.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("teamMembers")
        .filter((q) =>
          q.and(q.eq(q.field("teamId"), s.teamA), q.eq(q.field("memberId"), s.bob.memberId)),
        )
        .unique();
      await ctx.db.patch(row!._id, { role: "lead" });
    });
    const ownLink = await as(t, s, s.bob, (g) =>
      g.db.insert("repoLinks", repoLink(s.workspaceId, s.teamA)),
    );
    const ownRule = await as(t, s, s.bob, (g) =>
      g.db.insert("automationRules", rule(s.workspaceId, s.teamA)),
    );
    expect(
      await as(t, s, s.bob, (g) =>
        codeOf(() => g.db.insert("repoLinks", repoLink(s.workspaceId, s.teamB))),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await as(t, s, s.bob, (g) =>
        codeOf(() => g.db.insert("automationRules", rule(s.workspaceId, s.teamB))),
      ),
    ).toBe("FORBIDDEN");

    expect(
      await as(t, s, s.bob, (g) => codeOf(() => g.db.patch(ownLink, { defaultBranch: "dev" }))),
    ).toBeNull();
    expect(
      await as(t, s, s.bob, (g) => codeOf(() => g.db.patch(ownRule, { enabled: false }))),
    ).toBeNull();
    // Alice is only a member of team A: she reads the rows and cannot change them.
    expect(
      await as(t, s, s.alice, (g) => codeOf(() => g.db.patch(ownLink, { defaultBranch: "x" }))),
    ).toBe("FORBIDDEN");
    expect(
      await as(t, s, s.alice, (g) => codeOf(() => g.db.patch(ownRule, { enabled: true }))),
    ).toBe("FORBIDDEN");
  });

  it("repoLinks and automationRules: a team's rows read only with the team's scope", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("repoLinks", repoLink(s.workspaceId, s.teamB));
      await ctx.db.insert("automationRules", rule(s.workspaceId, s.teamB));
    });
    // Alice belongs to team A only; Bob to A and B; Carol is an admin and reads every team.
    for (const [person, count] of [
      [s.alice, 0],
      [s.bob, 1],
      [s.carol, 1],
    ] as const) {
      expect(await as(t, s, person, (g) => g.db.query("repoLinks").collect())).toHaveLength(count);
      expect(await as(t, s, person, (g) => g.db.query("automationRules").collect())).toHaveLength(
        count,
      );
    }
  });

  it("pullRequestLinks is a child of its issue: it reads and writes with the issue's team", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      workspaceId: s.workspaceId,
      operationId: newLogicalId(),
      issueId,
      teamId: s.teamB,
      title: "In team B",
    });
    const link = prLink(s.workspaceId, issueId);

    // Alice is not in team B: the root is unreadable, so the link is neither writable nor visible.
    expect(
      await as(t, s, s.alice, (g) => codeOf(() => g.db.insert("pullRequestLinks", link))),
    ).toBe("FORBIDDEN");
    // Bob is in team B and writes it; Alice then still cannot read it.
    const id = await as(t, s, s.bob, (g) => g.db.insert("pullRequestLinks", link));
    expect(id).toBeTruthy();
    expect(await as(t, s, s.alice, (g) => g.db.query("pullRequestLinks").collect())).toEqual([]);
    expect(await as(t, s, s.bob, (g) => g.db.query("pullRequestLinks").collect())).toHaveLength(1);
    // A link naming a missing issue is refused.
    expect(
      await as(t, s, s.olivia, (g) =>
        codeOf(() => g.db.insert("pullRequestLinks", prLink(s.workspaceId, newLogicalId()))),
      ),
    ).toBe("FORBIDDEN");
  });

  it("serverOnly GitHub tables have no ctx.db access", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("externalEvents", {
        provider: "github",
        deliveryId: "d1",
        event: "pull_request",
        status: "pending",
        attempts: 0,
        receivedAt: NOW,
      });
    });
    const visible = await as(t, s, s.olivia, (g) => g.db.query("externalEvents").collect());
    expect(visible).toEqual([]);
    const sysVisible = await as(t, s, s.olivia, (g) => g.sys.db.query("externalEvents").collect());
    expect(sysVisible).toHaveLength(1);
  });
});
