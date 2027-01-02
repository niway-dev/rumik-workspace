import { register } from "@convex-dev/better-auth/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addressKey,
  AUTH_RATE_LIMITED_ROUTES,
  retryAfterSeconds,
} from "../convex/lib/authRateLimit";
import { recipientKey } from "../convex/lib/rateLimits";
import {
  clientAddress,
  countedAddress,
  PROXY_SECRET_HEADER,
  VISITOR_IP_HEADER,
} from "../convex/lib/visitorAddress";
import { newTest } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ORIGIN = "http://localhost:3004";

function setup() {
  vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const t = newTest();
  register(t);
  return t;
}

type Fetcher = ReturnType<typeof setup>;

const post = (t: Fetcher, path: string, ip: string, body: unknown = {}) =>
  t.fetch(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      "x-forwarded-for": `203.0.113.99, ${ip}`,
    },
    body: JSON.stringify(body),
  });

const signUp = (t: Fetcher, ip: string, n: number) =>
  post(t, "/api/auth/sign-up/email", ip, {
    email: `user${n}@example.com`,
    password: "correct horse battery",
    name: "Test",
  });

/** What one address may sign up at once: an office joining together fits in it. */
const SIGN_UP_BURST = 30;

/** Takes sign-up tokens with a body Better Auth refuses, so no password is hashed. */
async function spendSignUps(t: Fetcher, ip: string, count: number): Promise<void> {
  for (let n = 0; n < count; n += 1) {
    expect((await post(t, "/api/auth/sign-up/email", ip, {})).status).not.toBe(429);
  }
}

describe("the client address", () => {
  it("takes the last x-forwarded-for hop, never a client-writable header, else one shared bucket", () => {
    expect(
      clientAddress(
        new Headers({ "cf-connecting-ip": "198.51.100.7", "x-forwarded-for": "1.1.1.1, 2.2.2.2" }),
      ),
    ).toBe("2.2.2.2");
    expect(clientAddress(new Headers({ "cf-connecting-ip": "198.51.100.7" }))).toBe("unknown");
    expect(clientAddress(new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2 " }))).toBe("2.2.2.2");
    expect(clientAddress(new Headers())).toBe("unknown");
  });

  it("counts an IPv6 visitor by their /64, and an IPv4 one by the address", () => {
    const home = countedAddress("2001:db8:0:7::1");
    expect(home).toBe("2001:db8:0:7::/64");
    for (const same of ["2001:0db8:0000:0007:aaaa:bbbb:cccc:dddd", "2001:DB8:0:7:1::"]) {
      expect(countedAddress(same)).toBe(home);
    }
    expect(countedAddress("2001:db8:0:8::1")).not.toBe(home);
    expect(countedAddress("::1")).toBe("0:0:0:0::/64");
    expect(countedAddress("198.51.100.7")).toBe("198.51.100.7");
    expect(countedAddress("::ffff:198.51.100.7")).toBe("198.51.100.7");
  });

  it("keys a bucket by a SHA-256 hex, never the address", async () => {
    const key = await addressKey("198.51.100.7");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("198");
    expect(await addressKey("198.51.100.7")).toBe(key);
    expect(await addressKey("198.51.100.8")).not.toBe(key);
  });

  it("rounds Retry-After up to whole seconds, at least one", () => {
    expect(retryAfterSeconds(0)).toBe(1);
    expect(retryAfterSeconds(1)).toBe(1);
    expect(retryAfterSeconds(1001)).toBe(2);
  });
});

describe("direct auth routes are rate limited per address (AC11, AC12)", () => {
  it("lets 30 sign-ups from one address in, then answers 429, Retry-After and a neutral body", async () => {
    const t = setup();
    await spendSignUps(t, "198.51.100.1", SIGN_UP_BURST - 1);
    expect((await signUp(t, "198.51.100.1", 0)).status).toBe(200);
    const blocked = await signUp(t, "198.51.100.1", 5);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(blocked.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(blocked.headers.get("access-control-allow-credentials")).toBe("true");
    expect(await blocked.json()).toEqual({
      code: "RATE_LIMITED",
      message: "Too many requests. Try again later.",
    });
  });

  it("keeps the count in the database, so another address is unaffected and the blocked one stays blocked", async () => {
    const t = setup();
    await spendSignUps(t, "198.51.100.1", SIGN_UP_BURST);
    expect((await signUp(t, "198.51.100.1", 6)).status).toBe(429);
    expect((await signUp(t, "198.51.100.2", 7)).status).toBe(200);
    const buckets = await t.run((ctx) => ctx.db.query("rateLimits").collect());
    const serialized = JSON.stringify(buckets);
    expect(serialized).not.toContain("198.51.100");
    expect(buckets.filter((row) => row.name === "authSignUp")).toHaveLength(2);
  });

  it("passes every call through while AUTH_RATE_LIMIT_DISABLED is true, and only then", async () => {
    const t = setup();
    vi.stubEnv("AUTH_RATE_LIMIT_DISABLED", "true");
    await spendSignUps(t, "198.51.100.9", SIGN_UP_BURST + 2);
    vi.stubEnv("AUTH_RATE_LIMIT_DISABLED", "yes");
    await spendSignUps(t, "198.51.100.9", SIGN_UP_BURST);
    expect((await signUp(t, "198.51.100.9", 12)).status).toBe(429);
  });

  it("is not escaped by sending a different cf-connecting-ip on each request", async () => {
    const t = setup();
    const spoofed = (n: number) =>
      t.fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-forwarded-for": "198.51.100.8",
          "cf-connecting-ip": `192.0.2.${n}`,
        },
        body: JSON.stringify({
          email: `spoof${n}@example.com`,
          password: "correct horse battery",
          name: "Test",
        }),
      });
    await spendSignUps(t, "198.51.100.8", SIGN_UP_BURST - 1);
    expect((await spoofed(1)).status).toBe(200);
    expect((await spoofed(2)).status).toBe(429);
  });

  it("refills with time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = setup();
    await spendSignUps(t, "198.51.100.1", SIGN_UP_BURST);
    expect((await signUp(t, "198.51.100.1", 5)).status).toBe(429);
    vi.advanceTimersByTime(3 * 60_000);
    expect((await signUp(t, "198.51.100.1", 6)).status).toBe(200);
  });

  it("lets a CORS preflight to a limited path reach the prefix route without spending a token", async () => {
    const t = setup();
    await spendSignUps(t, "198.51.100.77", SIGN_UP_BURST - 1);
    for (let n = 0; n < 8; n += 1) {
      const preflight = await t.fetch("/api/auth/sign-up/email", {
        method: "OPTIONS",
        headers: {
          origin: ORIGIN,
          "access-control-request-method": "POST",
          "x-forwarded-for": "198.51.100.77",
        },
      });
      expect(preflight.status).toBeLessThan(300);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    }
    // Eight preflights spent nothing: the address still has its last sign-up.
    expect((await signUp(t, "198.51.100.77", 1)).status).toBe(200);
  });

  it("limits the email senders to 10, sign-in to 30 and the code checks to 10", async () => {
    const t = setup();
    const allowedByRoute: Record<string, number> = {
      "/api/auth/send-verification-email": 10,
      "/api/auth/request-password-reset": 10,
      "/api/auth/sign-in/email": 30,
      "/api/auth/two-factor/verify-totp": 10,
      "/api/auth/two-factor/verify-backup-code": 10,
      "/api/auth/two-factor/enable": 10,
      "/api/auth/two-factor/disable": 10,
      "/api/auth/two-factor/generate-backup-codes": 10,
      "/api/auth/two-factor/get-totp-uri": 10,
    };
    let address = 0;
    for (const route of AUTH_RATE_LIMITED_ROUTES.filter((r) => r.limit !== "authSignUp")) {
      const allowed = allowedByRoute[route.path]!;
      // A fresh address per route, so one route's tokens never spend another's.
      const ip = `198.51.100.${100 + address++}`;
      for (let n = 0; n < allowed; n += 1) {
        // Better Auth answers (any status but 429): the request reached its handler.
        expect((await post(t, route.path, ip, { email: "nobody@example.com" })).status).not.toBe(
          429,
        );
      }
      expect((await post(t, route.path, ip, { email: "nobody@example.com" })).status).toBe(429);
    }
  });

  it("gives each limited route its own bucket", async () => {
    const t = setup();
    await spendSignUps(t, "198.51.100.4", SIGN_UP_BURST);
    expect((await signUp(t, "198.51.100.4", 9)).status).toBe(429);
    const other = await post(t, "/api/auth/sign-in/email", "198.51.100.4", {
      email: "nobody@example.com",
      password: "x",
    });
    expect(other.status).not.toBe(429);
  });

  it("never limits reading a session or the social redirect", async () => {
    const t = setup();
    for (let n = 0; n < 15; n += 1) {
      const res = await t.fetch("/api/auth/get-session", {
        method: "GET",
        headers: { origin: ORIGIN, "x-forwarded-for": "198.51.100.5" },
      });
      expect(res.status).not.toBe(429);
    }
    expect(AUTH_RATE_LIMITED_ROUTES.map((route) => route.path)).not.toContain(
      "/api/auth/get-session",
    );
    expect(AUTH_RATE_LIMITED_ROUTES.map((route) => route.path)).not.toContain(
      "/api/auth/sign-in/social",
    );
  });

  it("does not echo CORS headers for an origin that is not trusted", async () => {
    const t = setup();
    await spendSignUps(t, "198.51.100.6", SIGN_UP_BURST);
    const res = await t.fetch("/api/auth/sign-up/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
        "x-forwarded-for": "198.51.100.6",
      },
      body: JSON.stringify({
        email: "x@example.com",
        password: "correct horse battery",
        name: "x",
      }),
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("visitors of the web app, who all arrive from the Worker's address", () => {
  const SECRET = "p".repeat(32);
  const WORKER = "198.51.100.200";

  const viaWeb = (t: Fetcher, visitor: string, n: number, secret = SECRET, valid = true) =>
    t.fetch("/api/auth/sign-up/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": WORKER,
        [VISITOR_IP_HEADER]: visitor,
        [PROXY_SECRET_HEADER]: secret,
      },
      body: JSON.stringify(
        valid
          ? { email: `web${n}@example.com`, password: "correct horse battery", name: "Test" }
          : {},
      ),
    });

  it("limits each visitor alone: one over the limit does not stop the next person", async () => {
    const t = setup();
    vi.stubEnv("AUTH_PROXY_SECRET", SECRET);
    for (let n = 0; n < SIGN_UP_BURST; n += 1) {
      expect((await viaWeb(t, "192.0.2.1", n, SECRET, false)).status).not.toBe(429);
    }
    expect((await viaWeb(t, "192.0.2.1", 5)).status).toBe(429);
    expect((await viaWeb(t, "192.0.2.2", 6)).status).toBe(200);
  });

  it.each([
    ["a wrong secret", SECRET, "x".repeat(32)],
    ["a deployment with no secret", "", ""],
    ["a deployment whose secret is too short", "short", "short"],
  ])("ignores the named address with %s", async (_case, deployed, sent) => {
    const t = setup();
    vi.stubEnv("AUTH_PROXY_SECRET", deployed);
    for (let n = 0; n < SIGN_UP_BURST; n += 1) {
      await viaWeb(t, `192.0.2.${n}`, n, sent, false);
    }
    expect((await viaWeb(t, "192.0.2.99", 5, sent)).status).toBe(429);
  });
});

describe("password routes no client calls", () => {
  it.each(["/api/auth/verify-password", "/api/auth/change-password"])(
    "answers 404 on %s",
    async (path) => {
      const t = setup();
      const res = await post(t, path, "198.51.100.40", {
        password: "correct horse battery",
        currentPassword: "correct horse battery",
        newPassword: "new correct horse battery",
      });
      expect(res.status).toBe(404);
    },
  );
});

describe("auth mail is capped per recipient", () => {
  const EMAIL = "recipient@example.com";
  const OWNER = "198.51.100.50";

  function stubMailProvider(): { sent: string[]; down: boolean } {
    vi.stubEnv("EMAIL_PROVIDER", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_key");
    vi.stubEnv("MAIL_FROM", "no-reply@rumik.dev");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const mail = { sent: [] as string[], down: false };
    vi.stubGlobal("fetch", async (_url: unknown, init: { body: string }) => {
      if (mail.down) return new Response("{}", { status: 503 });
      mail.sent.push((JSON.parse(init.body) as { subject: string }).subject);
      return new Response(JSON.stringify({ id: `msg_${mail.sent.length}` }), { status: 200 });
    });
    return mail;
  }

  const createAccount = (t: Fetcher) =>
    post(t, "/api/auth/sign-up/email", OWNER, {
      email: EMAIL,
      password: "correct horse battery",
      name: "Recipient",
    });

  const requestReset = (t: Fetcher, ip: string) =>
    post(t, "/api/auth/request-password-reset", ip, { email: EMAIL });

  const resendVerification = (t: Fetcher, ip: string) =>
    post(t, "/api/auth/send-verification-email", ip, { email: EMAIL });

  async function repeat(times: number, call: () => Promise<Response>): Promise<void> {
    for (let n = 0; n < times; n += 1) await call();
  }

  const answer = async (res: Response) => ({ status: res.status, body: await res.json() });

  it("sends one address 5 reset mails a day, and another address still gets its own", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const mail = stubMailProvider();
    const t = setup();
    expect((await createAccount(t)).status).toBe(200);
    mail.sent.length = 0;

    const first = await answer(await requestReset(t, "192.0.2.1"));
    expect(first.status).toBe(200);
    await repeat(4, () => requestReset(t, "192.0.2.1"));
    expect(await answer(await requestReset(t, "192.0.2.1"))).toEqual(first);
    expect(mail.sent).toHaveLength(5);

    await requestReset(t, OWNER);
    expect(mail.sent).toHaveLength(6);

    const stored = JSON.stringify(await t.run((ctx) => ctx.db.query("rateLimits").collect()));
    expect(stored.toLowerCase()).not.toContain(EMAIL);
    expect(stored).not.toContain("192.0.2.1");

    vi.advanceTimersByTime(5 * 60 * 60_000);
    await repeat(2, () => requestReset(t, "192.0.2.1"));
    expect(mail.sent).toHaveLength(7);
  });

  it("stops at 20 a day for one recipient, not counting the mails it did not send", async () => {
    const mail = stubMailProvider();
    const t = setup();
    await createAccount(t);
    mail.sent.length = 0;

    await repeat(8, () => requestReset(t, "192.0.2.1"));
    for (const ip of ["192.0.2.2", "192.0.2.3", "192.0.2.4"]) {
      await repeat(5, () => requestReset(t, ip));
    }
    expect(mail.sent).toHaveLength(20);

    const refused = await answer(await requestReset(t, "192.0.2.5"));
    expect(refused.status).toBe(200);
    expect(mail.sent).toHaveLength(20);
  });

  it("counts each web visitor apart, not the Worker they arrive through", async () => {
    const mail = stubMailProvider();
    const t = setup();
    vi.stubEnv("AUTH_PROXY_SECRET", "p".repeat(32));
    await createAccount(t);
    mail.sent.length = 0;
    const viaWeb = (visitor: string) =>
      t.fetch("/api/auth/request-password-reset", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-forwarded-for": "198.51.100.200",
          [VISITOR_IP_HEADER]: visitor,
          [PROXY_SECRET_HEADER]: "p".repeat(32),
        },
        body: JSON.stringify({ email: EMAIL }),
      });

    await repeat(6, () => viaWeb("192.0.2.1"));
    await viaWeb("192.0.2.2");
    expect(mail.sent).toHaveLength(6);
  });

  it("counts the sign-up verification mail with the resends from the same address", async () => {
    const mail = stubMailProvider();
    const t = setup();
    expect((await createAccount(t)).status).toBe(200);
    expect(mail.sent).toHaveLength(1);

    const first = await answer(await resendVerification(t, OWNER));
    expect(first.status).toBe(200);
    await repeat(3, () => resendVerification(t, OWNER));
    expect(await answer(await resendVerification(t, OWNER))).toEqual(first);
    expect(mail.sent).toHaveLength(5);

    await requestReset(t, OWNER);
    expect(mail.sent).toHaveLength(6);
  });

  it("does not count a reset mail the provider refused", async () => {
    const mail = stubMailProvider();
    const t = setup();
    await createAccount(t);
    mail.sent.length = 0;

    mail.down = true;
    await repeat(5, async () => {
      const res = await requestReset(t, OWNER);
      expect(res.status).toBe(200);
      return res;
    });
    mail.down = false;
    await repeat(5, () => requestReset(t, OWNER));
    expect(mail.sent).toHaveLength(5);
  });

  it("does not count a verification mail the provider refused", async () => {
    const mail = stubMailProvider();
    const t = setup();
    mail.down = true;
    await createAccount(t);
    await repeat(4, () => resendVerification(t, OWNER));
    mail.down = false;
    await repeat(5, () => resendVerification(t, OWNER));
    expect(mail.sent).toHaveLength(5);
  });

  it("does not cap the logged links while no provider sends mail", async () => {
    const t = setup();
    const log = vi.mocked(console.log);
    await createAccount(t);
    await repeat(7, () => requestReset(t, OWNER));
    const links = log.mock.calls.filter((call) => String(call[0]).includes("password reset link"));
    expect(links).toHaveLength(7);
  });

  it("keeps the cap on while the per-address limit is switched off", async () => {
    const mail = stubMailProvider();
    const t = setup();
    vi.stubEnv("AUTH_RATE_LIMIT_DISABLED", "true");
    await createAccount(t);
    mail.sent.length = 0;
    await repeat(6, () => requestReset(t, OWNER));
    expect(mail.sent).toHaveLength(5);
  });

  it("keys a recipient by the normalized email", async () => {
    expect(await recipientKey("  Recipient@Example.COM ")).toBe(await recipientKey(EMAIL));
    expect(await recipientKey(EMAIL)).not.toContain("@");
  });
});
