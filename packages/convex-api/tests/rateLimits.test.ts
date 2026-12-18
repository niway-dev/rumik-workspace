import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { identityFor, newTest, seedWorkspace } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

const code = (c: string) => ({ data: { code: c } });
const rateLimited = { data: { code: "RATE_LIMITED", retryAfterMs: expect.any(Number) } };

const prose = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

describe("backend abuse rate limits", () => {
  it("rate limits createWorkspace per user without charging validation or conflict failures", async () => {
    const t = newTest();
    const alice = t.withIdentity(identityFor("alice@example.com"));
    const bob = t.withIdentity(identityFor("bob@example.com"));

    const make = (as: ReturnType<typeof t.withIdentity>, slug: string) =>
      as.mutation(api.workspaces.createWorkspace, {
        name: `WS ${slug}`,
        slug,
        issuePrefix: "RMK",
        timezone: "UTC",
        displayName: "User",
        firstTeam: { name: "Core", key: "COR" },
      });

    // Validation failures do not spend tokens.
    for (let i = 0; i < 6; i += 1) {
      await expect(make(alice, "BAD SLUG!")).rejects.toMatchObject(code("VALIDATION"));
    }

    // Burst capacity is 5 per user.
    for (let i = 0; i < 5; i += 1) {
      await make(alice, `alice-ws-${i}`);
    }

    // Duplicate slug fails before spending, and a fresh 6th workspace is rate limited.
    await expect(make(alice, "alice-ws-0")).rejects.toMatchObject(code("CONFLICT"));
    await expect(make(alice, "alice-ws-5")).rejects.toMatchObject(rateLimited);

    const workspaces = await t.run((ctx) => ctx.db.query("workspaces").collect());
    expect(workspaces).toHaveLength(5);

    // Another user has their own bucket.
    await expect(make(bob, "bob-ws-0")).resolves.toMatchObject({ slug: "bob-ws-0" });
  });

  it("rate limits saveBody per actor without blocking replays, failed writes, or other members", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t = newTest();
      const s = await seedWorkspace(t);
      const alice = t.withIdentity(s.alice.identity);
      const bob = t.withIdentity(s.bob.identity);
      const w = { workspaceId: s.workspaceId };

      const issueId = newLogicalId();
      await alice.mutation(api.issues.createIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId,
        teamId: s.teamA,
        title: "Rate limit body test",
      });

      // Validation / conflict calls do not spend tokens.
      for (let i = 0; i < 5; i += 1) {
        await expect(
          alice.mutation(api.bodies.saveBody, {
            ...w,
            operationId: newLogicalId(),
            rootKind: "issue",
            rootId: issueId,
            baseRev: 99,
            content: prose("stale"),
          }),
        ).rejects.toMatchObject(code("CONFLICT"));
      }

      // Burst capacity is 60 per actor.
      const firstOp = newLogicalId();
      await alice.mutation(api.bodies.saveBody, {
        ...w,
        operationId: firstOp,
        rootKind: "issue",
        rootId: issueId,
        baseRev: 0,
        content: prose("v1"),
      });
      for (let rev = 1; rev < 60; rev += 1) {
        await alice.mutation(api.bodies.saveBody, {
          ...w,
          operationId: newLogicalId(),
          rootKind: "issue",
          rootId: issueId,
          baseRev: rev,
          content: prose(`v${rev + 1}`),
        });
      }

      // 61st save is refused and does not advance rev.
      await expect(
        alice.mutation(api.bodies.saveBody, {
          ...w,
          operationId: newLogicalId(),
          rootKind: "issue",
          rootId: issueId,
          baseRev: 60,
          content: prose("v61"),
        }),
      ).rejects.toMatchObject(rateLimited);

      // Idempotent replay still succeeds when the bucket is empty.
      await expect(
        alice.mutation(api.bodies.saveBody, {
          ...w,
          operationId: firstOp,
          rootKind: "issue",
          rootId: issueId,
          baseRev: 0,
          content: prose("v1"),
        }),
      ).resolves.toEqual({ rev: 60 });

      // Another member in the same workspace has their own bucket.
      const bobIssueId = newLogicalId();
      await bob.mutation(api.issues.createIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId: bobIssueId,
        teamId: s.teamB,
        title: "Bob issue",
      });
      await expect(
        bob.mutation(api.bodies.saveBody, {
          ...w,
          operationId: newLogicalId(),
          rootKind: "issue",
          rootId: bobIssueId,
          baseRev: 0,
          content: prose("bob v1"),
        }),
      ).resolves.toEqual({ rev: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rate limits addComment per actor without blocking replays, failed writes, or other members", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t = newTest();
      const s = await seedWorkspace(t);
      const alice = t.withIdentity(s.alice.identity);
      const olivia = t.withIdentity(s.olivia.identity);
      const w = { workspaceId: s.workspaceId };

      const issueId = newLogicalId();
      await alice.mutation(api.issues.createIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId,
        teamId: s.teamA,
        title: "Rate limit comment test",
      });

      // Validation failures do not spend tokens.
      for (let i = 0; i < 5; i += 1) {
        await expect(
          alice.mutation(api.comments.addComment, {
            ...w,
            operationId: newLogicalId(),
            rootKind: "issue",
            rootId: issueId,
            body: "   ",
          }),
        ).rejects.toMatchObject(code("VALIDATION"));
      }

      // Burst capacity is 20 per actor.
      const firstOp = newLogicalId();
      const first = await alice.mutation(api.comments.addComment, {
        ...w,
        operationId: firstOp,
        rootKind: "issue",
        rootId: issueId,
        body: "comment 0",
      });
      for (let i = 1; i < 20; i += 1) {
        await alice.mutation(api.comments.addComment, {
          ...w,
          operationId: newLogicalId(),
          rootKind: "issue",
          rootId: issueId,
          body: `comment ${i}`,
        });
      }

      // 21st comment is refused and writes no row.
      await expect(
        alice.mutation(api.comments.addComment, {
          ...w,
          operationId: newLogicalId(),
          rootKind: "issue",
          rootId: issueId,
          body: "comment 20",
        }),
      ).rejects.toMatchObject(rateLimited);

      const comments = await alice.query(api.comments.listComments, {
        ...w,
        rootKind: "issue",
        rootId: issueId,
      });
      expect(comments).toHaveLength(20);

      // Idempotent replay still succeeds when the bucket is empty.
      await expect(
        alice.mutation(api.comments.addComment, {
          ...w,
          operationId: firstOp,
          rootKind: "issue",
          rootId: issueId,
          body: "comment 0",
        }),
      ).resolves.toEqual(first);

      // Another member in the same workspace has their own bucket.
      await expect(
        olivia.mutation(api.comments.addComment, {
          ...w,
          operationId: newLogicalId(),
          rootKind: "issue",
          rootId: issueId,
          body: "olivia comment",
        }),
      ).resolves.toMatchObject({ commentId: expect.any(String) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rate limits sendTestEmail per workspace without charging non-owner calls or scheduling refused sends", async () => {
    vi.useFakeTimers();
    try {
      const t = newTest();
      const s = await seedWorkspace(t);
      const olivia = t.withIdentity(s.olivia.identity);
      const carol = t.withIdentity(s.carol.identity);
      const erin = t.withIdentity(identityFor("erin@example.com"));

      const other = await erin.mutation(api.workspaces.createWorkspace, {
        name: "Other",
        slug: "other-email-ws",
        issuePrefix: "OTH",
        timezone: "UTC",
        displayName: "Erin",
        firstTeam: { name: "Core", key: "COR" },
      });

      // Non-owner calls fail before spending a token.
      for (let i = 0; i < 4; i += 1) {
        await expect(
          carol.mutation(api.emailActions.sendTestEmail, { workspaceId: s.workspaceId }),
        ).rejects.toMatchObject(code("FORBIDDEN"));
      }

      // Burst capacity is 3 per workspace.
      for (let i = 0; i < 3; i += 1) {
        await expect(
          olivia.mutation(api.emailActions.sendTestEmail, { workspaceId: s.workspaceId }),
        ).resolves.toEqual({ to: "olivia@example.com" });
      }

      // 4th send is rate limited and schedules no job.
      await expect(
        olivia.mutation(api.emailActions.sendTestEmail, { workspaceId: s.workspaceId }),
      ).rejects.toMatchObject(rateLimited);

      const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      expect(jobs).toHaveLength(3);

      // Another workspace has its own bucket.
      await expect(
        erin.mutation(api.emailActions.sendTestEmail, { workspaceId: other.workspaceId }),
      ).resolves.toEqual({ to: "erin@example.com" });
    } finally {
      vi.useRealTimers();
    }
  });
});
