import { register } from "@convex-dev/better-auth/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, components, internal } from "../convex/_generated/api";
import { assertSignupAllowed, createAuth } from "../convex/auth";
import {
  cleanOptionalText,
  isSignupInviteOnly,
  normalizeAllowlistEmail,
} from "../convex/lib/signupGate";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const code = (c: string) => ({ data: { code: c } });
const DAY = 24 * 60 * 60 * 1000;

const rows = (t: TestConvex) => t.run((ctx) => ctx.db.query("signupAllowlist").collect());
const approve = (
  t: TestConvex,
  emails: string[],
  extra: { batchLabel?: string; note?: string } = {},
) => t.mutation(internal.signupAllowlist.approveEmails, { emails, ...extra });
const check = (t: TestConvex, email: string) =>
  t.mutation(internal.signupAllowlist.checkAndConsumeForSignup, { email });

describe("signup gate helpers", () => {
  it('isSignupInviteOnly is true only for the exact string "true"', () => {
    expect(isSignupInviteOnly({ SIGNUP_INVITE_ONLY: "true" })).toBe(true);
    for (const value of [undefined, "", "false", "TRUE", "1", " true", "true "]) {
      expect(isSignupInviteOnly({ SIGNUP_INVITE_ONLY: value })).toBe(false);
    }
  });

  it("normalizeAllowlistEmail trims and lowercases, and rejects non-emails", () => {
    expect(normalizeAllowlistEmail("  Alice@Example.COM ")).toBe("alice@example.com");
    for (const bad of ["", "   ", "alice", "a@b", "a b@c.io", "@x.io"]) {
      expect(normalizeAllowlistEmail(bad)).toBeNull();
    }
  });

  it("cleanOptionalText trims, drops blanks and rejects an over-long value", () => {
    expect(cleanOptionalText(undefined, 5, "note")).toBeUndefined();
    expect(cleanOptionalText("   ", 5, "note")).toBeUndefined();
    expect(cleanOptionalText(" abc ", 5, "note")).toBe("abc");
    expect(() => cleanOptionalText("abcdef", 5, "note")).toThrow();
  });
});

describe("AC3: the allowlist", () => {
  it("approve normalizes, upserts and is idempotent", async () => {
    const t = newTest();
    const first = await approve(
      t,
      [" Alice@Example.com ", "alice@example.com", "bob@example.com"],
      {
        batchLabel: "batch-01",
      },
    );
    expect(first.results.map((r) => [r.emailNormalized, r.state])).toEqual([
      ["alice@example.com", "created"],
      ["bob@example.com", "created"],
    ]);
    const again = await approve(t, ["ALICE@example.com"]);
    expect(again.results).toEqual([
      { emailNormalized: "alice@example.com", state: "already_approved", redeemedAt: null },
    ]);
    const stored = await rows(t);
    expect(stored).toHaveLength(2);
    expect(stored.find((r) => r.emailNormalized === "alice@example.com")?.batchLabel).toBe(
      "batch-01",
    );
  });

  it("approve updates the label and note of an approved entry", async () => {
    const t = newTest();
    await approve(t, ["a@example.com"]);
    const res = await approve(t, ["a@example.com"], { batchLabel: "batch-02", note: "founder" });
    expect(res.results[0]?.state).toBe("updated");
    const [row] = await rows(t);
    expect(row).toMatchObject({ batchLabel: "batch-02", note: "founder", status: "approved" });
  });

  it("approve rejects an empty batch, more than 100 emails and an invalid address", async () => {
    const t = newTest();
    await expect(approve(t, [])).rejects.toMatchObject(code("VALIDATION"));
    const many = Array.from({ length: 101 }, (_, i) => `u${i}@example.com`);
    await expect(approve(t, many)).rejects.toMatchObject(code("VALIDATION"));
    await expect(approve(t, ["ok@example.com", "nope"])).rejects.toMatchObject(code("VALIDATION"));
    expect(await rows(t)).toHaveLength(0);
    await expect(approve(t, ["a@example.com"], { note: "x".repeat(241) })).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });

  it("an approved email is allowed and records redeemedAt once", async () => {
    const t = newTest();
    await approve(t, ["Alice@Example.com"]);
    expect(await check(t, "  ALICE@example.com ")).toEqual({ allowed: true, reason: "allowlist" });
    const [row] = await rows(t);
    expect(row?.redeemedAt).toBeTypeOf("number");
    const redeemedAt = row!.redeemedAt;
    await check(t, "alice@example.com");
    expect((await rows(t))[0]?.redeemedAt).toBe(redeemedAt);
  });

  it("an unknown, malformed or revoked email is refused", async () => {
    const t = newTest();
    await approve(t, ["gone@example.com"]);
    await t.mutation(internal.signupAllowlist.revokeEmail, { email: "Gone@example.com" });
    expect(await check(t, "gone@example.com")).toEqual({ allowed: false });
    expect(await check(t, "never@example.com")).toEqual({ allowed: false });
    expect(await check(t, "not-an-email")).toEqual({ allowed: false });
  });

  it("revoke before registration blocks, reports not_found, and re-approval restores", async () => {
    const t = newTest();
    await approve(t, ["a@example.com"]);
    const revoked = await t.mutation(internal.signupAllowlist.revokeEmail, {
      email: "a@example.com",
    });
    expect(revoked).toEqual({
      emailNormalized: "a@example.com",
      status: "revoked",
      alreadyRedeemed: false,
    });
    expect(
      await t.mutation(internal.signupAllowlist.revokeEmail, { email: "a@example.com" }),
    ).toMatchObject({ status: "revoked" });
    expect(
      await t.mutation(internal.signupAllowlist.revokeEmail, { email: "zzz@example.com" }),
    ).toEqual({ emailNormalized: "zzz@example.com", status: "not_found", alreadyRedeemed: false });
    const [row] = await rows(t);
    expect(row).toMatchObject({ status: "revoked" });
    expect(row?.revokedAt).toBeTypeOf("number");

    const again = await approve(t, ["a@example.com"]);
    expect(again.results[0]?.state).toBe("reapproved");
    expect((await rows(t))[0]?.revokedAt).toBeUndefined();
    expect(await check(t, "a@example.com")).toMatchObject({ allowed: true });
  });

  it("revoking after redemption reports it and keeps the redemption record", async () => {
    const t = newTest();
    await approve(t, ["a@example.com"]);
    await check(t, "a@example.com");
    expect(
      await t.mutation(internal.signupAllowlist.revokeEmail, { email: "a@example.com" }),
    ).toEqual({ emailNormalized: "a@example.com", status: "revoked", alreadyRedeemed: true });
    expect((await rows(t))[0]?.redeemedAt).toBeTypeOf("number");
  });
});

describe("AC4: workspace invitations", () => {
  async function invite(email: string) {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const { invitationId } = await olivia.mutation(api.invitations.createInvitation, {
      workspaceId: s.workspaceId,
      email,
      role: "member",
      teamIds: [],
    });
    return { t, s, olivia, invitationId };
  }

  it("an active invitation lets the invited email create an account", async () => {
    const { t } = await invite("Ana@Example.com");
    expect(await check(t, "ana@example.com")).toEqual({ allowed: true, reason: "invitation" });
    expect(await rows(t)).toHaveLength(0);
  });

  it("an expired invitation does not", async () => {
    const { t } = await invite("ana@example.com");
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("invitations").collect())[0]!;
      await ctx.db.patch(row._id, { expiresAt: Date.now() - DAY });
    });
    expect(await check(t, "ana@example.com")).toEqual({ allowed: false });
  });

  it("a revoked invitation does not", async () => {
    const { t, s, olivia, invitationId } = await invite("ana@example.com");
    await olivia.mutation(api.invitations.revokeInvitation, {
      workspaceId: s.workspaceId,
      invitationId,
    });
    expect(await check(t, "ana@example.com")).toEqual({ allowed: false });
  });

  it("an accepted invitation does not open a second sign-up", async () => {
    const { t } = await invite("ana@example.com");
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("invitations").collect())[0]!;
      await ctx.db.patch(row._id, { acceptedAt: Date.now() });
    });
    expect(await check(t, "ana@example.com")).toEqual({ allowed: false });
  });

  it("a revoked allowlist entry does not block a live invitation", async () => {
    const { t } = await invite("ana@example.com");
    await approve(t, ["ana@example.com"]);
    await t.mutation(internal.signupAllowlist.revokeEmail, { email: "ana@example.com" });
    expect(await check(t, "ana@example.com")).toEqual({ allowed: true, reason: "invitation" });
  });
});

describe("getAllowlistStatus", () => {
  it("returns entries, filters by status and email, and honours a limit", async () => {
    const t = newTest();
    await approve(t, ["a@example.com", "b@example.com", "c@example.com"]);
    await t.mutation(internal.signupAllowlist.revokeEmail, { email: "b@example.com" });
    const all = await t.query(internal.signupAllowlist.getAllowlistStatus, {});
    expect(all.entries).toHaveLength(3);
    const revoked = await t.query(internal.signupAllowlist.getAllowlistStatus, {
      status: "revoked",
    });
    expect(revoked.entries.map((e) => e.emailNormalized)).toEqual(["b@example.com"]);
    const some = await t.query(internal.signupAllowlist.getAllowlistStatus, {
      emails: [" A@example.com", "missing@example.com"],
    });
    expect(some.entries.map((e) => e.emailNormalized)).toEqual(["a@example.com"]);
    const one = await t.query(internal.signupAllowlist.getAllowlistStatus, { limit: 1 });
    expect(one.entries).toHaveLength(1);
  });

  it("reports counts for a redeemed email and never any content", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    await t.run(async (ctx) => {
      for (const [table, next] of [
        ["issueCounters", 6],
        ["docCounters", 3],
      ] as const) {
        const row = (await ctx.db.query(table).collect())[0];
        if (row === undefined) await ctx.db.insert(table, { workspaceId: s.workspaceId, next });
        else await ctx.db.patch(row._id, { next });
      }
    });
    await approve(t, ["olivia@example.com"]);
    await check(t, "olivia@example.com");
    const { entries } = await t.query(internal.signupAllowlist.getAllowlistStatus, {
      emails: ["olivia@example.com"],
    });
    const [entry] = entries;
    expect(entry?.redeemedAt).toBeTypeOf("number");
    expect(entry?.workspaces).toHaveLength(1);
    expect(entry?.workspaces[0]).toMatchObject({
      slug: "rumik",
      role: "owner",
      activeMembers: 4,
      issuesAllocated: 5,
      docsAllocated: 2,
      limits: null,
    });
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain("Rumik Studio");
    expect(serialized).not.toContain("Team A");
  });
});

describe("AC1 and AC2: the Better Auth hook", () => {
  const signUp = (t: TestConvex, email: string) =>
    t.fetch("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3004" },
      body: JSON.stringify({ email, password: "correct horse battery", name: "Test" }),
    });
  const users = (t: TestConvex) =>
    t.run(async (ctx) => {
      const page = await ctx.runQuery(components.betterAuth.adapter.findMany, {
        model: "user",
        paginationOpts: { cursor: null, numItems: 50 },
      });
      return page.page as { email: string }[];
    });

  function setup(inviteOnly: string | undefined) {
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("SIGNUP_INVITE_ONLY", inviteOnly ?? "");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const t = newTest();
    register(t);
    return { t, log };
  }

  it.each([undefined, "false", "TRUE", "1"])(
    "stays open when SIGNUP_INVITE_ONLY is %j, whatever the allowlist holds",
    async (value) => {
      const { t, log } = setup(value);
      await approve(t, ["someone-else@example.com"]);
      await t.mutation(internal.signupAllowlist.revokeEmail, { email: "someone-else@example.com" });
      const res = await signUp(t, "open@example.com");
      expect(res.status).toBe(200);
      expect((await users(t)).map((u) => u.email)).toEqual(["open@example.com"]);
      expect(log.mock.calls.some((call) => String(call[0]).includes("verification link"))).toBe(
        true,
      );
    },
  );

  it("refuses an unapproved email with SIGNUP_WAITLIST_ONLY: no user and no verification email", async () => {
    const { t, log } = setup("true");
    const res = await signUp(t, "stranger@example.com");
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "SIGNUP_WAITLIST_ONLY" });
    expect(await users(t)).toEqual([]);
    expect(log.mock.calls.some((call) => String(call[0]).includes("verification link"))).toBe(
      false,
    );
  });

  it("lets an approved email in whatever its casing, and then records redeemedAt", async () => {
    const { t } = setup("true");
    await approve(t, ["Alice@Example.com "]);
    const res = await signUp(t, "ALICE@example.com");
    expect(res.status).toBe(200);
    expect((await users(t)).map((u) => u.email)).toEqual(["alice@example.com"]);
    expect((await rows(t))[0]?.redeemedAt).toBeTypeOf("number");
  });

  it("refuses a revoked email, and an invitation holder gets in", async () => {
    const { t } = setup("true");
    await approve(t, ["gone@example.com"]);
    await t.mutation(internal.signupAllowlist.revokeEmail, { email: "gone@example.com" });
    expect((await signUp(t, "gone@example.com")).status).toBe(422);
    const s = await seedWorkspace(t);
    await t.withIdentity(s.olivia.identity).mutation(api.invitations.createInvitation, {
      workspaceId: s.workspaceId,
      email: "ana@example.com",
      role: "member",
      teamIds: [],
    });
    expect((await signUp(t, "ana@example.com")).status).toBe(200);
    expect((await users(t)).map((u) => u.email)).toEqual(["ana@example.com"]);
  });

  it("revoking after the account exists leaves it signed up (the hook only runs on creation)", async () => {
    const { t } = setup("true");
    await approve(t, ["a@example.com"]);
    expect((await signUp(t, "a@example.com")).status).toBe(200);
    await t.mutation(internal.signupAllowlist.revokeEmail, { email: "a@example.com" });
    expect((await users(t)).map((u) => u.email)).toEqual(["a@example.com"]);
  });

  it("covers Google and every other creation path: the OAuth user insert runs the same hook", async () => {
    const { t } = setup("true");
    await approve(t, ["ok@example.com"]);
    const attempt = (email: string) =>
      t.run(async (ctx) => {
        const auth = createAuth(ctx as never);
        const { internalAdapter } = await auth.$context;
        return await internalAdapter.createOAuthUser(
          { email, name: "G", emailVerified: true },
          { providerId: "google", accountId: `g-${email}` },
        );
      });
    await expect(attempt("stranger@example.com")).rejects.toMatchObject({
      body: { code: "SIGNUP_WAITLIST_ONLY" },
    });
    expect(await users(t)).toEqual([]);
    await expect(attempt("ok@example.com")).resolves.toBeTruthy();
    expect((await users(t)).map((u) => u.email)).toEqual(["ok@example.com"]);
  });

  it("fails closed when the context cannot run the check", async () => {
    await expect(
      assertSignupAllowed({} as never, "a@example.com", { SIGNUP_INVITE_ONLY: "true" }),
    ).rejects.toMatchObject({ body: { code: "SIGNUP_WAITLIST_ONLY" } });
    await expect(assertSignupAllowed({} as never, "a@example.com", {})).resolves.toBeUndefined();
  });
});
