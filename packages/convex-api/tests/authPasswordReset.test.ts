import { register } from "@convex-dev/better-auth/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newTest } from "./helpers";

const ORIGIN = "http://localhost:3004";

function cookieHeader(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const raw =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [response.headers.get("set-cookie") ?? ""];
  return raw
    .flatMap((value) => value.split(/,(?=\s*[\w-]+=)/))
    .map((value) => value.split(";")[0]!.trim())
    .filter((value) => value !== "")
    .join("; ");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("password reset revokes existing sessions", () => {
  it("invalidates the current session and accepts only the new password", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const t = newTest();
    register(t);

    const email = "reset@example.com";
    const oldPassword = "correct horse battery";
    const newPassword = "new correct horse battery";

    const signUp = await t.fetch("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: oldPassword, name: "Reset" }),
    });
    expect(signUp.status).toBe(200);

    const links = () => log.mock.calls.map((call) => String(call[0])).join("\n");
    const verificationUrl = /https?:\/\/\S+verify-email\S+/.exec(links())?.[0];
    expect(verificationUrl).toBeDefined();
    const verify = new URL(verificationUrl!);
    await t.fetch(`${verify.pathname}${verify.search}`, {
      method: "GET",
      headers: { origin: ORIGIN },
    });

    const signIn = (password: string) =>
      t.fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ email, password }),
      });

    const sessionA = await signIn(oldPassword);
    expect(sessionA.status).toBe(200);
    const cookieA = cookieHeader(sessionA);
    expect(cookieA).not.toBe("");

    const getSession = (cookie: string) =>
      t.fetch("/api/auth/get-session", {
        method: "GET",
        headers: { origin: ORIGIN, cookie },
      });
    const before = await getSession(cookieA);
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({ user: { email } });

    const requested = await t.fetch("/api/auth/request-password-reset", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email }),
    });
    expect(requested.status).toBe(200);
    const resetLog = log.mock.calls
      .map((call) => String(call[0]))
      .find((line) => line.includes("password reset link"));
    expect(resetLog).toBeDefined();
    const token = /\/reset-password\/([^/?#\s]+)/.exec(resetLog!)![1]!;

    const reset = await t.fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ newPassword, token }),
    });
    expect(reset.status).toBe(200);

    const after = await getSession(cookieA);
    expect(after.status).toBe(200);
    expect(await after.json()).toBeNull();

    const convexToken = await t.fetch("/api/auth/convex/token", {
      method: "GET",
      headers: { origin: ORIGIN, cookie: cookieA },
    });
    expect(convexToken.status).toBeGreaterThanOrEqual(400);

    expect((await signIn(oldPassword)).status).toBe(401);
    const newSession = await signIn(newPassword);
    expect(newSession.status).toBe(200);
    expect(cookieHeader(newSession)).not.toBe("");
  });
});
