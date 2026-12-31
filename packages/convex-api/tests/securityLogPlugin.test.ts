import { register } from "@convex-dev/better-auth/test";
import { createEmailVerificationToken } from "better-auth/api";
import { APIError } from "better-auth/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Doc } from "../convex/_generated/dataModel";
import { securityLogPlugin, type AccountAuditEvent } from "../convex/lib/securityLogPlugin";
import { newTest, type TestConvex } from "./helpers";

const ORIGIN = "http://localhost:3004";
const SECRET = "s".repeat(32);
type AuditRow = Doc<"auditEvents">;

const allEvents = (t: TestConvex) => t.run((ctx) => ctx.db.query("auditEvents").collect());
const eventsOf = async (t: TestConvex, action: AuditRow["action"]) =>
  (await allEvents(t)).filter((event) => event.action === action);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type HookInput = {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Headers;
  returned?: unknown;
  responseHeaders?: Headers;
  newSession?: { user?: { id?: string } } | null;
  findUserByEmail?: (email: string) => Promise<{ user: { id: string } } | null>;
  findVerificationValue?: (
    identifier: string,
  ) => Promise<{ value: string; expiresAt: Date } | null>;
};

async function runAfter(
  path: string,
  input: HookInput,
  recorded: AccountAuditEvent[],
  failWrite = false,
): Promise<void> {
  const plugin = securityLogPlugin(async (event) => {
    if (failWrite) throw new Error("write failed for alice@example.com secret-password");
    recorded.push(event);
  });
  const hook = plugin.hooks?.after?.[0];
  if (hook === undefined) throw new Error("missing after hook");
  await (hook.handler as unknown as (context: unknown) => Promise<unknown>)({
    path,
    body: input.body ?? {},
    query: input.query ?? {},
    headers: input.headers ?? new Headers(),
    context: {
      returned: input.returned,
      responseHeaders: input.responseHeaders ?? new Headers(),
      newSession: input.newSession ?? null,
      internalAdapter: {
        findUserByEmail: input.findUserByEmail ?? (async () => null),
        findVerificationValue: input.findVerificationValue ?? (async () => null),
      },
    },
  });
}

function fakeJwt(payload: Record<string, unknown>): string {
  const part = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `header.${part}.signature`;
}

function redirect(location: string | null): { error: APIError; headers: Headers } {
  const headers = new Headers();
  if (location !== null) headers.set("location", location);
  return { error: new APIError("FOUND", undefined, headers), headers };
}

describe("security log account plugin", () => {
  it("records no failure when another plugin turns sign-in into a second step", async () => {
    const recorded: AccountAuditEvent[] = [];
    await runAfter(
      "/sign-in/email",
      {
        body: { email: "alice@example.com", password: "secret-password" },
        returned: { twoFactorRedirect: true },
        findUserByEmail: async () => ({ user: { id: "u1" } }),
      },
      recorded,
    );
    expect(recorded).toEqual([]);
  });

  it("records a sign-in failure only when Better Auth returns an APIError", async () => {
    const recorded: AccountAuditEvent[] = [];
    await runAfter(
      "/sign-in/email",
      {
        body: { email: "alice@example.com", password: "wrong-password" },
        returned: new APIError("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD" }),
        findUserByEmail: async () => ({ user: { id: "u1" } }),
      },
      recorded,
    );
    expect(recorded).toEqual([
      {
        action: "account.sign_in_failed",
        actor: { kind: "user", id: "u1" },
        target: { kind: "account", id: "u1" },
        outcome: "failure",
      },
    ]);
    expect(JSON.stringify(recorded)).not.toContain("alice@example.com");
  });

  it("keeps sign-in working and logs no personal data when the event write fails", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const recorded: AccountAuditEvent[] = [];
    await expect(
      runAfter(
        "/sign-in/email",
        {
          body: { email: "alice@example.com", password: "secret-password" },
          newSession: { user: { id: "u1" } },
        },
        recorded,
        true,
      ),
    ).resolves.toBeUndefined();
    expect(recorded).toEqual([]);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(String(errorLog.mock.calls[0]?.[0])).not.toMatch(/alice|secret|u1/);
  });

  it("does not treat a non-error callback redirect as a failed sign-in", async () => {
    const recorded: AccountAuditEvent[] = [];
    const nonError = redirect("/auth/callback");
    await runAfter(
      "/callback/:id",
      { returned: nonError.error, responseHeaders: nonError.headers },
      recorded,
    );
    expect(recorded).toEqual([]);
  });

  it("records an error callback redirect with a hashed address key for throttling", async () => {
    const recorded: AccountAuditEvent[] = [];
    const failure = redirect("http://localhost:3004/error?error=state_not_found");
    await runAfter(
      "/callback/:id",
      {
        headers: new Headers({ "x-forwarded-for": "198.51.100.4, 203.0.113.9" }),
        returned: failure.error,
        responseHeaders: failure.headers,
      },
      recorded,
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      action: "account.sign_in_failed",
      actor: { kind: "user", id: "unknown" },
      outcome: "failure",
    });
    expect(recorded[0]!.rateLimitKey).toMatch(/^[0-9a-f]{64}$/);
    expect(recorded[0]!.rateLimitKey).not.toContain("203.0.113.9");
  });

  it("fails closed on verify-email responses that do not prove success", async () => {
    const recorded: AccountAuditEvent[] = [];
    const token = fakeJwt({ userId: "u1", email: "alice@example.com" });
    const noLocation = redirect(null);
    await runAfter(
      "/verify-email",
      {
        query: { token },
        returned: noLocation.error,
        responseHeaders: new Headers(),
      },
      recorded,
    );
    const errorRedirect = redirect("/?error=INVALID_TOKEN");
    await runAfter(
      "/verify-email",
      {
        query: { token },
        returned: errorRedirect.error,
        responseHeaders: errorRedirect.headers,
      },
      recorded,
    );
    await runAfter("/verify-email", { query: { token }, returned: { status: false } }, recorded);
    expect(recorded).toEqual([]);
  });

  it("records a verified email only after a proven success response", async () => {
    const recorded: AccountAuditEvent[] = [];
    await runAfter(
      "/verify-email",
      {
        query: { token: fakeJwt({ userId: "u1", email: "alice@example.com" }) },
        returned: { status: true, user: null },
      },
      recorded,
    );
    expect(recorded).toEqual([
      {
        action: "account.email_verified",
        actor: { kind: "user", id: "u1" },
        target: { kind: "account", id: "u1" },
        outcome: "success",
      },
    ]);
  });
});

function authTest() {
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const t = newTest();
  register(t);
  return { t, log };
}

const logText = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls.map((call) => String(call[0])).join("\n");

async function signUp(t: TestConvex, log: { mock: { calls: unknown[][] } }, email: string) {
  const res = await t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: "correct horse battery", name: "Test" }),
  });
  expect(res.status).toBe(200);
  const url = /https?:\/\/\S+verify-email\S+/.exec(logText(log))?.[0];
  expect(url).toBeDefined();
  return new URL(url!);
}

async function verify(t: TestConvex, url: URL) {
  return await t.fetch(`${url.pathname}${url.search}`, {
    method: "GET",
    headers: { origin: ORIGIN },
  });
}

describe("security log account events through Better Auth", () => {
  it("logs no verification for a bad or expired token, then logs the real one", async () => {
    const { t, log } = authTest();
    const email = "verify@example.com";
    const valid = await signUp(t, log, email);
    const bad = await t.fetch(
      `/api/auth/verify-email?token=not-a-token&callbackURL=${encodeURIComponent("/")}`,
      { method: "GET", headers: { origin: ORIGIN } },
    );
    expect(bad.status).toBe(302);
    const expiredToken = await createEmailVerificationToken(SECRET, email, undefined, -60, {
      userId: "expired-user",
    });
    const expired = await t.fetch(
      `/api/auth/verify-email?token=${expiredToken}&callbackURL=${encodeURIComponent("/")}`,
      { method: "GET", headers: { origin: ORIGIN } },
    );
    expect(expired.status).toBe(302);
    expect(await eventsOf(t, "account.email_verified")).toEqual([]);

    const ok = await verify(t, valid);
    expect(ok.status).toBe(302);
    const verified = await eventsOf(t, "account.email_verified");
    expect(verified).toHaveLength(1);
    expect(verified[0]!.actor.id).not.toBe("unknown");
    expect(verified[0]!.workspaceId).toBeUndefined();
  });

  it("records a 403 unverified sign-in as denied, not as a generic failure", async () => {
    const { t, log } = authTest();
    const email = "denied@example.com";
    await signUp(t, log, email);
    const res = await t.fetch("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: "correct horse battery" }),
    });
    expect(res.status).toBe(403);
    const failed = await eventsOf(t, "account.sign_in_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      outcome: "denied",
      actor: { kind: "user", id: failed[0]!.actor.id },
      target: { kind: "account", id: failed[0]!.actor.id },
    });
    expect(failed[0]!.actor.id).not.toBe("unknown");
  });

  it("accepts the reset token from the query, logs no rejected reset, and logs the completed one", async () => {
    const { t, log } = authTest();
    const email = "reset-query@example.com";
    const verification = await signUp(t, log, email);
    await verify(t, verification);
    const requested = await t.fetch("/api/auth/request-password-reset", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email }),
    });
    expect(requested.status).toBe(200);
    const resetLine = log.mock.calls
      .map((call) => String(call[0]))
      .find((line) => line.includes("password reset link"));
    const token = /\/reset-password\/([^/?#\s]+)/.exec(resetLine!)![1]!;

    const invalid = await t.fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ newPassword: "new correct horse battery", token: "invalid" }),
    });
    expect(invalid.status).toBe(400);
    const tooShort = await t.fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ newPassword: "short", token }),
    });
    expect(tooShort.status).toBe(400);
    expect(await eventsOf(t, "account.password_reset_completed")).toEqual([]);

    const completed = await t.fetch(`/api/auth/reset-password?token=${token}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ newPassword: "new correct horse battery" }),
    });
    expect(completed.status).toBe(200);
    const events = await eventsOf(t, "account.password_reset_completed");
    expect(events).toHaveLength(1);
    expect(events[0]!.actor.id).not.toBe("unknown");
  });

  it("ignores a non-error callback POST redirect and throttles failed callback writes", async () => {
    const { t } = authTest();
    const post = await t.fetch("/api/auth/callback/google", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": "203.0.113.20",
      },
      body: "{}",
    });
    expect(post.status).toBe(302);
    expect(await eventsOf(t, "account.sign_in_failed")).toEqual([]);

    const failing = (ip: string) =>
      t.fetch("/api/auth/callback/google?error=access_denied", {
        method: "GET",
        headers: { origin: ORIGIN, "x-forwarded-for": ip },
      });
    for (let i = 0; i < 8; i += 1) {
      expect((await failing("203.0.113.21")).status).toBe(302);
    }
    expect(await eventsOf(t, "account.sign_in_failed")).toHaveLength(5);
    expect((await failing("203.0.113.22")).status).toBe(302);
    expect(await eventsOf(t, "account.sign_in_failed")).toHaveLength(6);
  });
});
