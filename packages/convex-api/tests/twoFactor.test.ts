import { register } from "@convex-dev/better-auth/test";
import { convexClient, crossDomainClient } from "@convex-dev/better-auth/client/plugins";
import { createAuthClient } from "better-auth/client";
import { twoFactorClient } from "better-auth/client/plugins";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Doc } from "../convex/_generated/dataModel";
import { createAuth } from "../convex/auth";
import { newTest, type TestConvex } from "./helpers";
import { browser, ORIGIN, PASSWORD, totpFrom, wrongCode } from "./twoStepHelpers";

const SITE = "https://happy-otter-123.convex.site";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function setup() {
  vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const t = newTest();
  register(t);
  return { t, log };
}

async function createVerifiedUser(
  t: TestConvex,
  log: ReturnType<typeof setup>["log"],
  email: string,
) {
  const signUp = await t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD, name: "Two Step" }),
  });
  expect(signUp.status).toBe(200);
  const line = log.mock.calls
    .map((call) => String(call[0]))
    .findLast((entry) => entry.includes(`verification link for ${email}`));
  const url = new URL(/https?:\/\/\S+verify-email\S+/.exec(line!)![0]);
  await t.fetch(`${url.pathname}${url.search}`, { method: "GET", headers: { origin: ORIGIN } });
}

async function enrolled(email = "two-step@example.com") {
  const { t, log } = setup();
  await createVerifiedUser(t, log, email);
  const owner = browser(t, "198.51.100.200");
  expect((await owner.signIn(email)).status).toBe(200);
  const enable = await owner.post("/two-factor/enable", { password: PASSWORD });
  expect(enable.status).toBe(200);
  const { totpURI, backupCodes } = (await enable.json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  const confirm = await owner.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) });
  expect(confirm.status).toBe(200);
  return { t, log, email, owner, totpURI, backupCodes };
}

type AuditRow = Doc<"auditEvents">;
const actionsSince = async (t: TestConvex, since: number) =>
  (await t.run((ctx) => ctx.db.query("auditEvents").collect()))
    .slice(since)
    .map((event: AuditRow) => `${event.action}:${event.outcome}`);
const eventCount = async (t: TestConvex) =>
  (await t.run((ctx) => ctx.db.query("auditEvents").collect())).length;

describe("plugin order", () => {
  it("runs two-step sign-in before the security log, and cross-domain cookies last", () => {
    const { options } = createAuth({} as never, { optionsOnly: true });
    expect(options.plugins?.map((plugin) => plugin.id)).toEqual([
      "convex",
      "two-step-guard",
      "two-factor",
      "security-log",
      "cross-domain",
    ]);
  });
});

describe("two-step sign-in", () => {
  it("names the account under Rumik and hands out ten recovery codes", async () => {
    const { totpURI, backupCodes } = await enrolled();
    expect(new URL(totpURI).searchParams.get("issuer")).toBe("Rumik");
    expect(backupCodes).toHaveLength(10);
  });

  it("gives no session for the password alone", async () => {
    const { t, email } = await enrolled();
    const visitor = browser(t);
    const response = await visitor.signIn(email);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ twoFactorRedirect: true });
    expect([...visitor.jar.keys()].filter((name) => name.includes("session_token"))).toEqual([]);
    expect(await visitor.session()).toBeNull();
    expect((await visitor.get("/convex/token")).status).toBeGreaterThanOrEqual(400);
  });

  it("signs in with the right code and not with a wrong one", async () => {
    const { t, email, totpURI } = await enrolled();
    const visitor = browser(t);
    await visitor.signIn(email);
    const code = await totpFrom(totpURI);
    const refused = await visitor.post("/two-factor/verify-totp", { code: wrongCode(code) });
    expect(refused.status).toBe(401);
    expect(await visitor.session()).toBeNull();
    expect((await visitor.post("/two-factor/verify-totp", { code })).status).toBe(200);
    expect(await visitor.session()).toMatchObject({ user: { email, twoFactorEnabled: true } });
  });

  it("accepts a recovery code once", async () => {
    const { t, email, backupCodes } = await enrolled();
    const first = browser(t);
    await first.signIn(email);
    const code = backupCodes[0]!;
    expect((await first.post("/two-factor/verify-backup-code", { code })).status).toBe(200);
    expect(await first.session()).toMatchObject({ user: { email } });

    const second = browser(t);
    await second.signIn(email);
    expect((await second.post("/two-factor/verify-backup-code", { code })).status).toBe(401);
    expect(await second.session()).toBeNull();
  });

  it("refuses a code for an attempt older than ten minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, email, totpURI } = await enrolled();
    const visitor = browser(t);
    await visitor.signIn(email);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const response = await visitor.post("/two-factor/verify-totp", {
      code: await totpFrom(totpURI),
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "INVALID_TWO_FACTOR_COOKIE" });
    expect(await visitor.session()).toBeNull();
  });

  it("stays on after a password reset", async () => {
    const { t, log, email } = await enrolled();
    const visitor = browser(t);
    expect((await visitor.post("/request-password-reset", { email })).status).toBe(200);
    const line = log.mock.calls
      .map((call) => String(call[0]))
      .findLast((entry) => entry.includes("password reset link"));
    const token = /\/reset-password\/([^/?#\s]+)/.exec(line!)![1]!;
    const newPassword = "new correct horse battery";
    expect((await visitor.post("/reset-password", { newPassword, token })).status).toBe(200);
    const response = await visitor.signIn(email, newPassword);
    expect(await response.json()).toMatchObject({ twoFactorRedirect: true });
    expect(await visitor.session()).toBeNull();
  });

  it("replaces the recovery codes after the password", async () => {
    const { t, email, owner, backupCodes } = await enrolled();
    const refused = await owner.post("/two-factor/generate-backup-codes", {
      password: "nope-nope",
    });
    expect(refused.status).toBe(400);
    const response = await owner.post("/two-factor/generate-backup-codes", { password: PASSWORD });
    expect(response.status).toBe(200);
    const fresh = ((await response.json()) as { backupCodes: string[] }).backupCodes;

    const visitor = browser(t);
    await visitor.signIn(email);
    const old = await visitor.post("/two-factor/verify-backup-code", { code: backupCodes[0] });
    expect(old.status).toBe(401);
    const next = await visitor.post("/two-factor/verify-backup-code", { code: fresh[0] });
    expect(next.status).toBe(200);
  });

  it("is turned off with the password, and sign-in is one step again", async () => {
    const { t, email, owner } = await enrolled();
    expect((await owner.post("/two-factor/disable", { password: "nope-nope" })).status).toBe(400);
    expect((await owner.post("/two-factor/disable", { password: PASSWORD })).status).toBe(200);
    const visitor = browser(t);
    expect((await (await visitor.signIn(email)).json()) as object).not.toHaveProperty(
      "twoFactorRedirect",
    );
    expect(await visitor.session()).toMatchObject({ user: { email } });
  });

  it("locks the account after ten wrong codes, whatever the address", async () => {
    const { t, email, totpURI } = await enrolled();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const visitor = browser(t, `198.51.100.${10 + attempt}`);
      await visitor.signIn(email);
      const code = wrongCode(await totpFrom(totpURI));
      expect((await visitor.post("/two-factor/verify-totp", { code })).status).toBe(401);
    }
    const visitor = browser(t, "198.51.100.99");
    await visitor.signIn(email);
    const response = await visitor.post("/two-factor/verify-totp", {
      code: await totpFrom(totpURI),
    });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: "ACCOUNT_TEMPORARILY_LOCKED" });
  });

  it.each(["/two-factor/verify-totp", "/two-factor/verify-backup-code"])(
    "limits %s to ten calls per address in one shared bucket",
    async (path) => {
      const { t } = setup();
      const caller = browser(t, "198.51.100.50");
      for (let attempt = 0; attempt < 10; attempt += 1) {
        expect((await caller.post("/two-factor/verify-totp", { code: "000000" })).status).not.toBe(
          429,
        );
      }
      const blocked = await caller.post(path, { code: "000000" });
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get("retry-after")).toBeTruthy();
      const elsewhere = browser(t, "198.51.100.51");
      expect((await elsewhere.post(path, { code: "000000" })).status).not.toBe(429);
    },
  );

  it.each([
    ["/two-factor/verify-totp", "totp"],
    ["/two-factor/verify-backup-code", "backup"],
  ])("does not record %s on an ageing session as turning two-step on", async (path, kind) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, owner, totpURI, backupCodes } = await enrolled();
    vi.setSystemTime(Date.now() + 2 * DAY);
    const before = await eventCount(t);
    const code = kind === "totp" ? await totpFrom(totpURI) : backupCodes[0];
    expect((await owner.post(path, { code })).status).toBe(200);
    expect(await actionsSince(t, before)).toEqual(
      kind === "totp" ? [] : ["account.recovery_code_used:success"],
    );
  });
});

const DAY = 24 * 60 * 60_000;
const SIGNED_IN_CALLS = [
  "/two-factor/get-totp-uri",
  "/two-factor/disable",
  "/two-factor/enable",
  "/two-factor/generate-backup-codes",
] as const;

async function guessFromManyAddresses(jar: Map<string, string>, t: TestConvex, count: number) {
  for (let attempt = 0; attempt < count; attempt += 1) {
    const thief = browser(t, `203.0.113.${attempt + 1}`);
    for (const [name, value] of jar) thief.jar.set(name, value);
    const path = SIGNED_IN_CALLS[attempt % SIGNED_IN_CALLS.length]!;
    expect((await thief.post(path, { password: "wrong-password" })).status).toBe(400);
  }
}

describe("per-account limit on two-step calls from a signed-in session", () => {
  it.each([...SIGNED_IN_CALLS, "/two-factor/verify-totp", "/two-factor/verify-backup-code"])(
    "refuses %s after ten calls from other addresses",
    async (path) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { t, owner } = await enrolled();
      vi.setSystemTime(Date.now() + 5 * 60_000);
      await guessFromManyAddresses(owner.jar, t, 10);
      const elsewhere = browser(t, "203.0.113.200");
      for (const [name, value] of owner.jar) elsewhere.jar.set(name, value);
      const blocked = await elsewhere.post(path, { password: PASSWORD, code: "000000" });
      expect(blocked.status).toBe(429);
      expect(await blocked.json()).toMatchObject({ code: "RATE_LIMITED" });
      expect(blocked.headers.get("retry-after")).toBeTruthy();
    },
  );

  it("counts the desktop's header session in the same account bucket", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, owner } = await enrolled();
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await guessFromManyAddresses(owner.jar, t, 10);
    const desktop = await t.fetch("/api/auth/two-factor/get-totp-uri", {
      method: "POST",
      headers: {
        origin: "tauri://localhost",
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.201",
        "better-auth-cookie": [...owner.jar].map(([name, value]) => `; ${name}=${value}`).join(""),
      },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(desktop.status).toBe(429);
    expect(desktop.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
  });

  it("does not stop the person signing in with a code, or another account", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, log, email, owner, totpURI } = await enrolled();
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await guessFromManyAddresses(owner.jar, t, 10);

    const visitor = browser(t, "198.51.100.77");
    await visitor.signIn(email);
    expect(
      (await visitor.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) })).status,
    ).toBe(200);

    await createVerifiedUser(t, log, "other@example.com");
    const other = browser(t, "198.51.100.78");
    await other.signIn("other@example.com");
    expect((await other.post("/two-factor/enable", { password: PASSWORD })).status).toBe(200);
  });

  it("lets a caller without a session spend nothing from the account", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, owner } = await enrolled();
    vi.setSystemTime(Date.now() + 5 * 60_000);
    const [sessionCookie] = [...owner.jar.keys()].filter((name) => name.includes("session_token"));
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const stranger = browser(t, `203.0.113.${attempt + 1}`);
      const token = decodeURIComponent(owner.jar.get(sessionCookie!)!).split(".")[0]!;
      stranger.jar.set(sessionCookie!, `${token}.forged`);
      expect((await stranger.post("/two-factor/get-totp-uri", { password: "x" })).status).toBe(401);
    }
    expect((await owner.post("/two-factor/get-totp-uri", { password: PASSWORD })).status).toBe(200);
  });

  it("leaves the sign-in lockout alone for a stranger who never gave the password", async () => {
    const { t, email, totpURI } = await enrolled();
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const stranger = browser(t, `203.0.113.${attempt + 1}`);
      const refused = await stranger.post("/two-factor/verify-totp", { code: "000000" });
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({ code: "INVALID_TWO_FACTOR_COOKIE" });
    }
    const visitor = browser(t, "198.51.100.77");
    await visitor.signIn(email);
    expect(
      (await visitor.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) })).status,
    ).toBe(200);
  });
});

const NEW_SECRET = "n".repeat(32);
const NEWER_SECRET = "m".repeat(32);

describe("rotating the auth secret by adding a version", () => {
  it("keeps codes, recovery codes and tokens working for accounts enrolled before", async () => {
    const { t, email, totpURI, backupCodes } = await enrolled();
    const before = browser(t);
    await before.signIn(email);
    await before.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) });
    expect((await before.get("/convex/token")).status).toBe(200);

    vi.stubEnv("BETTER_AUTH_SECRETS", `2:${NEW_SECRET}`);
    expect(await before.session()).toBeNull();

    const byCode = browser(t, "198.51.100.71");
    await byCode.signIn(email);
    expect(
      (await byCode.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) })).status,
    ).toBe(200);
    expect((await byCode.get("/convex/token")).status).toBe(200);

    const byRecovery = browser(t, "198.51.100.72");
    await byRecovery.signIn(email);
    expect(
      (await byRecovery.post("/two-factor/verify-backup-code", { code: backupCodes[0] })).status,
    ).toBe(200);
  });

  it("ends a pending sign-in and an unused verification link", async () => {
    const { t, log, email, totpURI } = await enrolled();
    const waiting = browser(t, "198.51.100.75");
    await waiting.signIn(email);
    const unverified = "unused-link@example.com";
    await browser(t, "198.51.100.76").post("/sign-up/email", {
      email: unverified,
      password: PASSWORD,
      name: "Unused Link",
    });
    const line = log.mock.calls
      .map((call) => String(call[0]))
      .findLast((entry) => entry.includes(`verification link for ${unverified}`));
    const link = new URL(/https?:\/\/\S+verify-email\S+/.exec(line!)![0]);

    vi.stubEnv("BETTER_AUTH_SECRETS", `2:${NEW_SECRET}`);
    const code = await waiting.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) });
    expect(code.status).toBe(401);
    expect(await code.json()).toMatchObject({ code: "INVALID_TWO_FACTOR_COOKIE" });
    await t.fetch(`${link.pathname}${link.search}`, { headers: { origin: ORIGIN } });
    const signIn = await browser(t, "198.51.100.77").signIn(unverified);
    expect(signIn.status).toBe(403);
  });

  it("keeps an enrolment made between two rotations", async () => {
    const { t, email, owner } = await enrolled();
    expect((await owner.post("/two-factor/disable", { password: PASSWORD })).status).toBe(200);
    vi.stubEnv("BETTER_AUTH_SECRETS", `2:${NEW_SECRET}`);
    const again = browser(t, "198.51.100.73");
    await again.signIn(email);
    const enable = await again.post("/two-factor/enable", { password: PASSWORD });
    const { totpURI } = (await enable.json()) as { totpURI: string };
    await again.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) });

    vi.stubEnv("BETTER_AUTH_SECRETS", `3:${NEWER_SECRET},2:${NEW_SECRET}`);
    const visitor = browser(t, "198.51.100.74");
    await visitor.signIn(email);
    expect(
      (await visitor.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) })).status,
    ).toBe(200);
  });
});

const TRUST_COOKIE = "trust_device";
const PENDING = { twoFactorRedirect: true };

async function signedValue(value: string, encoding: "base64" | "base64url"): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode("s".repeat(32)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Buffer.from(mac).toString(encoding);
}

async function plantTrustCookie(t: TestConvex, userId: string): Promise<string> {
  const identifier = "trust-device-AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  await t.run(async (ctx) => {
    const auth = await createAuth(ctx as never).$context;
    await auth.internalAdapter.createVerificationValue({
      identifier,
      value: userId,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  });
  const value = `${await signedValue(`${userId}!${identifier}`, "base64url")}!${identifier}`;
  const signed = `${value}.${await signedValue(value, "base64")}`;
  return `better-auth.${TRUST_COOKIE}=${encodeURIComponent(signed)}`;
}

describe("two-step sign-in cannot be remembered", () => {
  it.each(["/two-factor/verify-totp", "/two-factor/verify-backup-code"])(
    "issues no trust cookie from %s, so the next sign-in asks for a code",
    async (path) => {
      const { t, email, totpURI, backupCodes } = await enrolled();
      const visitor = browser(t);
      await visitor.signIn(email);
      const code = path.endsWith("totp") ? await totpFrom(totpURI) : backupCodes[0];
      const verified = await visitor.post(path, { code, trustDevice: true });
      expect(verified.status).toBe(200);
      expect([...visitor.jar.keys()].filter((name) => name.includes(TRUST_COOKIE))).toEqual([]);
      expect(await (await visitor.signIn(email)).json()).toMatchObject(PENDING);
    },
  );

  it.each(["cookie", "better-auth-cookie"])(
    "asks for a code when a trust record is presented in the %s header",
    async (header) => {
      const { t, email, owner } = await enrolled();
      const userId = ((await owner.session()) as { user: { id: string } }).user.id;
      const response = await t.fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.30",
          [header]: await plantTrustCookie(t, userId),
        },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      expect(await response.json()).toMatchObject(PENDING);
    },
  );

  it.each(["/two-factor/send-otp", "/two-factor/verify-otp"])(
    "does not serve %s, since no codes are sent",
    async (path) => {
      const { t, email } = await enrolled();
      const visitor = browser(t);
      await visitor.signIn(email);
      expect((await visitor.post(path, { code: "000000" })).status).toBe(404);
    },
  );

  it("signs in and records it when a recovery code is sent asking for no session", async () => {
    const { t, email, backupCodes } = await enrolled();
    const visitor = browser(t);
    await visitor.signIn(email);
    const before = await eventCount(t);
    const response = await visitor.post("/two-factor/verify-backup-code", {
      code: backupCodes[0],
      disableSession: true,
    });
    expect(response.status).toBe(200);
    expect(await visitor.session()).toMatchObject({ user: { email } });
    expect((await actionsSince(t, before)).sort()).toEqual([
      "account.recovery_code_used:success",
      "account.signed_in:success",
    ]);
  });
});

describe("two-step settings of a signed-in account", () => {
  const PASSWORD_PATHS = [
    "/two-factor/enable",
    "/two-factor/disable",
    "/two-factor/generate-backup-codes",
    "/two-factor/get-totp-uri",
  ];

  it.each(PASSWORD_PATHS)("limits the password check of %s in one shared bucket", async (path) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, email, backupCodes } = await enrolled();
    vi.setSystemTime(Date.now() + 5 * 60_000);
    const holder = browser(t, "198.51.100.60");
    await holder.signIn(email);
    await holder.post("/two-factor/verify-backup-code", { code: backupCodes[0] });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const guess = await holder.post(PASSWORD_PATHS[attempt % 4]!, { password: "nope-nope" });
      expect(guess.status).not.toBe(429);
    }
    const blocked = await holder.post(path, { password: PASSWORD });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
  });

  it("does not replace the secret or the recovery codes of an enrolled account", async () => {
    const { t, email, owner, totpURI, backupCodes } = await enrolled();
    const again = await owner.post("/two-factor/enable", { password: PASSWORD });
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ code: "TOTP_ALREADY_ENABLED" });

    const first = browser(t);
    await first.signIn(email);
    const code = await totpFrom(totpURI);
    expect((await first.post("/two-factor/verify-totp", { code })).status).toBe(200);
    const second = browser(t);
    await second.signIn(email);
    const recovery = await second.post("/two-factor/verify-backup-code", { code: backupCodes[0] });
    expect(recovery.status).toBe(200);
  });
});

async function challenge(t: TestConvex, email: string, address: string) {
  const visitor = browser(t, address);
  expect(await (await visitor.signIn(email)).json()).toMatchObject(PENDING);
  return visitor;
}

const fromDesktop = (t: TestConvex, jar: Map<string, string>, address: string, code: string) =>
  t.fetch("/api/auth/two-factor/verify-totp", {
    method: "POST",
    headers: {
      origin: "tauri://localhost",
      "content-type": "application/json",
      "x-forwarded-for": address,
      "better-auth-cookie": [...jar].map(([name, value]) => `; ${name}=${value}`).join(""),
    },
    body: JSON.stringify({ code }),
  });

describe("per-account limit on the code step of a sign-in", () => {
  it.each([
    ["/two-factor/verify-totp", "INVALID_CODE"],
    ["/two-factor/verify-backup-code", "INVALID_BACKUP_CODE"],
  ])("checks at most eleven codes sent at once to %s", async (path, refusal) => {
    const { t, email, totpURI } = await enrolled();
    const waiting = [];
    for (let index = 0; index < 20; index += 1) {
      waiting.push(await challenge(t, email, `198.51.100.${100 + index}`));
    }
    const code = wrongCode(await totpFrom(totpURI));
    const responses = await Promise.all(waiting.map((visitor) => visitor.post(path, { code })));
    const bodies = await Promise.all(
      responses.map(async (response) => (await response.json()) as { code?: string }),
    );
    expect(bodies.filter((body) => body.code === refusal).length).toBeLessThanOrEqual(11);
    expect(bodies.filter((body) => body.code === "RATE_LIMITED")).toHaveLength(9);
  });

  it("keeps nothing from the account for a request whose code is never checked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, email, totpURI } = await enrolled();
    const open = await challenge(t, email, "198.51.100.80");
    const bodies = [{}, { code: 123456 }];
    const paths = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const sender = browser(t, `203.0.113.${attempt + 1}`);
      for (const [name, value] of open.jar) sender.jar.set(name, value);
      const refused = await sender.post(paths[attempt % 2]!, bodies[attempt % 2]);
      expect(refused.status).toBe(400);
    }
    const holder = await challenge(t, email, "198.51.100.81");
    expect(
      (await holder.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) })).status,
    ).toBe(200);
  });

  it("counts the desktop's header challenge, and lets a person sign in several times", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { t, email, totpURI, backupCodes } = await enrolled();
    for (let device = 0; device < 5; device += 1) {
      const visitor = await challenge(t, email, `198.51.100.${30 + device}`);
      const response = await visitor.post("/two-factor/verify-backup-code", {
        code: backupCodes[device],
      });
      expect(response.status).toBe(200);
    }
    const desktop = await challenge(t, email, "198.51.100.40");
    const signedIn = await fromDesktop(t, desktop.jar, "198.51.100.40", await totpFrom(totpURI));
    expect(signedIn.status).toBe(200);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const visitor = await challenge(t, email, `198.51.100.${50 + attempt}`);
      const code = wrongCode(await totpFrom(totpURI));
      expect((await visitor.post("/two-factor/verify-totp", { code })).status).toBe(401);
    }
    const blocked = await challenge(t, email, "198.51.100.60");
    const response = await fromDesktop(t, blocked.jar, "198.51.100.60", await totpFrom(totpURI));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(response.headers.get("retry-after")).toBeTruthy();

    vi.setSystemTime(Date.now() + 60_000);
    const later = await challenge(t, email, "198.51.100.61");
    expect(
      (await later.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) })).status,
    ).toBe(200);
  });

  it("spends nothing for a challenge cookie with a wrong signature", async () => {
    const { t, email, totpURI } = await enrolled();
    const real = await challenge(t, email, "198.51.100.70");
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const forger = browser(t, `203.0.113.${attempt + 1}`);
      for (const [name, value] of real.jar) {
        forger.jar.set(name, `${decodeURIComponent(value).split(".")[0]!}.forged`);
      }
      expect((await forger.post("/two-factor/verify-totp", { code: "000000" })).status).toBe(401);
    }
    expect(
      (await real.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) })).status,
    ).toBe(200);
  });

  it("does not serve the challenge lookup over HTTP", async () => {
    const { t, email } = await enrolled();
    const visitor = await challenge(t, email, "198.51.100.71");
    for (const path of ["/pending-two-step-user", "/two-step-guard/pending-two-step-user"]) {
      expect((await visitor.get(path)).status).toBe(404);
      expect((await visitor.post(path, {})).status).toBe(404);
    }
  });
});

describe("two-step sign-in from the desktop webview", () => {
  it("carries the pending cookie in Set-Better-Auth-Cookie, and the code then works", async () => {
    const { t, email, totpURI } = await enrolled();
    const stored = new Map<string, string>();
    const moved: string[] = [];
    const client = createAuthClient({
      baseURL: SITE,
      plugins: [
        convexClient(),
        twoFactorClient(),
        crossDomainClient({
          storage: {
            getItem: (key) => stored.get(key) ?? null,
            setItem: (key, value) => void stored.set(key, value),
          },
        }),
      ],
      fetchOptions: {
        customFetchImpl: async (input, init) => {
          const url = new URL(String(input));
          const headers = new Headers(init?.headers);
          headers.set("origin", "tauri://localhost");
          const response = await t.fetch(`${url.pathname}${url.search}`, {
            method: init?.method ?? "GET",
            headers: Object.fromEntries(headers),
            ...(init?.body ? { body: String(init.body) } : {}),
          });
          expect(response.headers.get("set-cookie")).toBeNull();
          moved.push(response.headers.get("set-better-auth-cookie") ?? "");
          return response;
        },
      },
    });

    const signedIn = await client.signIn.email({ email, password: PASSWORD });
    expect(signedIn.error).toBeNull();
    expect(signedIn.data).toMatchObject({ twoFactorRedirect: true });
    expect(moved.at(-1)).toContain("two_factor=");
    expect((await client.getSession()).data).toBeNull();

    const verified = await client.twoFactor.verifyTotp({ code: await totpFrom(totpURI) });
    expect(verified.error).toBeNull();
    expect((await client.getSession()).data).toMatchObject({ user: { email } });
  });
});

describe("two-step sign-in in the security log", () => {
  it("records turning it on, and no sign-in for the password alone", async () => {
    const { t, log } = setup();
    const email = "log@example.com";
    await createVerifiedUser(t, log, email);
    const owner = browser(t);
    await owner.signIn(email);
    const enable = await owner.post("/two-factor/enable", { password: PASSWORD });
    const { totpURI } = (await enable.json()) as { totpURI: string };
    let before = await eventCount(t);
    await owner.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) });
    expect(await actionsSince(t, before)).toEqual(["account.two_factor_enabled:success"]);

    before = await eventCount(t);
    const visitor = browser(t);
    await visitor.signIn(email);
    expect(await actionsSince(t, before)).toEqual([]);
    await visitor.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) });
    expect(await actionsSince(t, before)).toEqual(["account.signed_in:success"]);
  });

  it("records a failed code, a used recovery code, new codes and turning it off", async () => {
    const { t, email, owner, totpURI, backupCodes } = await enrolled();
    const userId = ((await owner.session()) as { user: { id: string } }).user.id;

    let before = await eventCount(t);
    const visitor = browser(t);
    await visitor.signIn(email);
    await visitor.post("/two-factor/verify-totp", { code: wrongCode(await totpFrom(totpURI)) });
    await visitor.post("/two-factor/verify-backup-code", { code: "not-a-code" });
    expect(await actionsSince(t, before)).toEqual([
      "account.two_factor_failed:failure",
      "account.two_factor_failed:failure",
    ]);

    before = await eventCount(t);
    await visitor.post("/two-factor/verify-backup-code", { code: backupCodes[0] });
    expect((await actionsSince(t, before)).sort()).toEqual([
      "account.recovery_code_used:success",
      "account.signed_in:success",
    ]);

    before = await eventCount(t);
    await owner.post("/two-factor/generate-backup-codes", { password: PASSWORD });
    await owner.post("/two-factor/disable", { password: PASSWORD });
    expect(await actionsSince(t, before)).toEqual([
      "account.recovery_codes_regenerated:success",
      "account.two_factor_disabled:success",
    ]);

    const events = await t.run((ctx) => ctx.db.query("auditEvents").collect());
    for (const event of events.slice(1)) {
      expect(event.actor).toEqual({ kind: "user", id: userId });
      expect(event.target).toEqual({ kind: "account", id: userId });
    }
    const dump = JSON.stringify(events);
    expect(dump).not.toContain(email);
    expect(dump).not.toContain(backupCodes[0]);
    expect(dump).not.toContain(new URL(totpURI).searchParams.get("secret"));
  });
});
