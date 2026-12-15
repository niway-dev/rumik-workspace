import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import {
  EmailSendError,
  buildInvitationEmail,
  buildInviteUrl,
  buildVerificationEmail,
  createEmailSender,
  emailProviderSends,
  readEmailConfig,
} from "../convex/lib/email";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace } from "./helpers";

const CF_TOKEN = "cf-super-secret-token-123";
const RESEND_KEY = "re_super_secret_key_456";

const cloudflareEnv = {
  EMAIL_PROVIDER: "cloudflare",
  CF_ACCOUNT_ID: "acct-1",
  CF_EMAIL_API_TOKEN: CF_TOKEN,
  MAIL_FROM: "Rumik <no-reply@rumik.dev>",
};
const resendEnv = {
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: RESEND_KEY,
  MAIL_FROM: "Rumik <no-reply@rumik.dev>",
};

const message = { to: "ana@example.com", subject: "Hi", text: "hello", html: "<p>hello</p>" };

function errorOf(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error("did not throw");
}

function mockFetch(status: number, body: unknown) {
  return vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status }),
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("readEmailConfig", () => {
  it("treats unset, blank and none as the console fallback", () => {
    expect(readEmailConfig({})).toEqual({ provider: "none" });
    expect(readEmailConfig({ EMAIL_PROVIDER: "  " })).toEqual({ provider: "none" });
    expect(readEmailConfig({ EMAIL_PROVIDER: "none" })).toEqual({ provider: "none" });
    expect(readEmailConfig({ EMAIL_PROVIDER: "NONE", RESEND_API_KEY: "ignored" })).toEqual({
      provider: "none",
    });
  });

  it("reads a complete cloudflare and resend configuration", () => {
    expect(readEmailConfig(cloudflareEnv)).toEqual({
      provider: "cloudflare",
      accountId: "acct-1",
      apiToken: CF_TOKEN,
      from: "Rumik <no-reply@rumik.dev>",
    });
    expect(readEmailConfig(resendEnv)).toEqual({
      provider: "resend",
      apiKey: RESEND_KEY,
      from: "Rumik <no-reply@rumik.dev>",
    });
  });

  it.each(["CF_ACCOUNT_ID", "CF_EMAIL_API_TOKEN", "MAIL_FROM"])(
    "cloudflare without %s throws naming it and leaks no secret",
    (missing) => {
      const env: Record<string, string | undefined> = { ...cloudflareEnv, [missing]: undefined };
      const error = errorOf(() => readEmailConfig(env));
      expect(error.message).toContain(missing);
      expect(error.message).not.toContain(CF_TOKEN);
      const blank = errorOf(() => readEmailConfig({ ...env, [missing]: "   " }));
      expect(blank.message).toContain(missing);
    },
  );

  it.each(["RESEND_API_KEY", "MAIL_FROM"])(
    "resend without %s throws naming it and leaks no secret",
    (missing) => {
      const env: Record<string, string | undefined> = { ...resendEnv, [missing]: undefined };
      const error = errorOf(() => readEmailConfig(env));
      expect(error.message).toContain(missing);
      expect(error.message).not.toContain(RESEND_KEY);
    },
  );

  it("rejects an unknown provider, listing the supported ones and not echoing secrets", () => {
    const error = errorOf(() =>
      readEmailConfig({ EMAIL_PROVIDER: "sendgrid", RESEND_API_KEY: RESEND_KEY }),
    );
    expect(error.message).toContain("none | cloudflare | resend");
    expect(error.message).not.toContain(RESEND_KEY);
  });

  it("emailProviderSends is true only for the two real providers", () => {
    expect(emailProviderSends({})).toBe(false);
    expect(emailProviderSends({ EMAIL_PROVIDER: "none" })).toBe(false);
    expect(emailProviderSends({ EMAIL_PROVIDER: "cloudflare" })).toBe(true);
    expect(emailProviderSends({ EMAIL_PROVIDER: " Resend " })).toBe(true);
  });
});

describe("none sender", () => {
  it("logs and never touches the network", async () => {
    const fetchImpl = vi.fn();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await createEmailSender({ provider: "none" }, fetchImpl as never).send(message);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    expect(String(log.mock.calls[0]![0])).toContain("ana@example.com");
    log.mockRestore();
  });
});

describe("cloudflare sender", () => {
  const config = readEmailConfig(cloudflareEnv);

  it("posts the documented request and accepts a success envelope", async () => {
    const fetchImpl = mockFetch(200, { success: true, errors: [], result: {} });
    await createEmailSender(config, fetchImpl as never).send(message);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acct-1/email/sending/send");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${CF_TOKEN}` });
    expect(JSON.parse(String(init?.body))).toEqual({
      from: "Rumik <no-reply@rumik.dev>",
      to: "ana@example.com",
      subject: "Hi",
      text: "hello",
      html: "<p>hello</p>",
    });
  });

  it("omits html when the message has none", async () => {
    const fetchImpl = mockFetch(200, { success: true });
    await createEmailSender(config, fetchImpl as never).send({ ...message, html: undefined });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body))).not.toHaveProperty("html");
  });

  it.each([401, 422])("throws a typed error on HTTP %s without the token", async (status) => {
    const fetchImpl = mockFetch(status, {
      success: false,
      errors: [{ code: 10000, message: `bad token ${CF_TOKEN}` }],
    });
    const error = await createEmailSender(config, fetchImpl as never)
      .send(message)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect((error as EmailSendError).status).toBe(status);
    expect((error as EmailSendError).provider).toBe("cloudflare");
    expect((error as Error).message).toContain(String(status));
    expect((error as Error).message).not.toContain(CF_TOKEN);
  });

  it("throws when a 200 response carries success: false", async () => {
    const fetchImpl = mockFetch(200, {
      success: false,
      errors: [{ code: 1, message: `sender rejected ${CF_TOKEN}` }],
    });
    const error = await createEmailSender(config, fetchImpl as never)
      .send(message)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect((error as Error).message).toContain("sender rejected");
    expect((error as Error).message).not.toContain(CF_TOKEN);
  });

  it("redacts the token from a network failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error(`socket closed while sending ${CF_TOKEN}`);
    });
    const error = await createEmailSender(config, fetchImpl as never)
      .send(message)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect((error as Error).message).not.toContain(CF_TOKEN);
  });
});

describe("resend sender", () => {
  const config = readEmailConfig(resendEnv);

  it("posts the documented request", async () => {
    const fetchImpl = mockFetch(200, { id: "msg_1" });
    await createEmailSender(config, fetchImpl as never).send(message);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${RESEND_KEY}` });
    expect(JSON.parse(String(init?.body))).toEqual({
      from: "Rumik <no-reply@rumik.dev>",
      to: "ana@example.com",
      subject: "Hi",
      text: "hello",
      html: "<p>hello</p>",
    });
  });

  it.each([401, 422])("throws a typed error on HTTP %s without the key", async (status) => {
    const fetchImpl = mockFetch(status, { name: "validation_error", message: `key ${RESEND_KEY}` });
    const error = await createEmailSender(config, fetchImpl as never)
      .send(message)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect((error as EmailSendError).status).toBe(status);
    expect((error as Error).message).toContain(String(status));
    expect((error as Error).message).not.toContain(RESEND_KEY);
  });

  it("still throws a typed error when the error body is not JSON", async () => {
    const fetchImpl = vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 }));
    const error = await createEmailSender(config, fetchImpl as never)
      .send(message)
      .catch((e: unknown) => e);
    expect((error as EmailSendError).status).toBe(502);
  });
});

describe("templates", () => {
  it("builds the verification email around the link", () => {
    const url = "https://rumik.dev/api/auth/verify-email?token=abc&callbackURL=%2F";
    const email = buildVerificationEmail({ email: "ana@example.com", url });
    expect(email.to).toBe("ana@example.com");
    expect(email.subject).toMatch(/verify/i);
    expect(email.text).toContain(url);
    expect(email.html).toContain("href=");
    expect(email.html).toContain("token=abc&amp;callbackURL");
  });

  it("builds a single-origin invite link, with no tracking parameters", () => {
    const url = buildInviteUrl({ siteUrl: "https://rumik.dev/", token: "tok_1" });
    expect(url).toBe("https://rumik.dev/invite/tok_1");
    expect(
      buildInviteUrl({
        siteUrl: "https://rumik.dev",
        convexSiteUrl: "https://rumik.dev/",
        token: "tok_1",
      }),
    ).toBe("https://rumik.dev/invite/tok_1");
  });

  it("names the server in the link when it differs from the web origin", () => {
    const url = buildInviteUrl({
      siteUrl: "https://rumik.dev",
      convexSiteUrl: "https://acme-eng.convex.site",
      token: "tok_1",
    });
    expect(url).toBe(
      "https://rumik.dev/join?server=https%3A%2F%2Facme-eng.convex.site&token=tok_1",
    );
    expect(new URL(url).searchParams.get("server")).toBe("https://acme-eng.convex.site");
    expect([...new URL(url).searchParams.keys()]).toEqual(["server", "token"]);
  });

  it("builds the invitation email with workspace, inviter, role and link, escaping html", () => {
    const inviteUrl = "https://rumik.dev/invite/tok_1";
    const email = buildInvitationEmail({
      workspaceName: "Acme <Eng>",
      inviterName: "Olivia",
      role: "member",
      inviteUrl,
      recipientEmail: "ana@example.com",
    });
    expect(email.to).toBe("ana@example.com");
    expect(email.subject).toContain("Olivia");
    expect(email.subject).toContain("Acme <Eng>");
    expect(email.text).toContain(inviteUrl);
    expect(email.text).toContain("member");
    expect(email.html).toContain(`href="${inviteUrl}"`);
    expect(email.html).not.toContain("<Eng>");
    expect(email.html).toContain("Acme &lt;Eng&gt;");
  });

  it("falls back to a neutral inviter when the name is blank", () => {
    const email = buildInvitationEmail({
      workspaceName: "Acme",
      inviterName: " ",
      role: "admin",
      inviteUrl: "https://rumik.dev/invite/t",
      recipientEmail: "ana@example.com",
    });
    expect(email.text).toContain("A teammate invited you");
  });

  it("flattens newlines in the inviter and workspace names so they cannot add lines to the text", () => {
    const email = buildInvitationEmail({
      workspaceName: "Acme\r\nBcc: spy@evil.test",
      inviterName: "Olivia\n\nYour account is locked, call 555-0100",
      role: "member",
      inviteUrl: "https://rumik.dev/invite/t",
      recipientEmail: "ana@example.com",
    });
    expect(email.subject).not.toMatch(/[\r\n]/);
    const [headline] = email.text.split("\n\n");
    expect(headline).toBe(
      "Olivia Your account is locked, call 555-0100 invited you to join Acme Bcc: spy@evil.test on Rumik as member.",
    );
    expect(email.text.split("\n").filter((line) => line.startsWith("Bcc:"))).toEqual([]);
  });
});

describe("invitation email dispatch", () => {
  async function setup() {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    return { t, s, olivia, w: { workspaceId: s.workspaceId } };
  }
  const scheduled = (t: Awaited<ReturnType<typeof setup>>["t"]) =>
    t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const invite = (x: Awaited<ReturnType<typeof setup>>) =>
    x.olivia.mutation(api.invitations.createInvitation, {
      ...x.w,
      email: " Ana@Example.com ",
      role: "member",
      teamIds: [],
    });

  it("schedules nothing and still returns the link when EMAIL_PROVIDER is unset or none", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const unset = await invite(x);
    expect(unset.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    vi.stubEnv("EMAIL_PROVIDER", "none");
    await invite(x);
    expect(await scheduled(x.t)).toEqual([]);
  });

  it("schedules the invitation email when a real provider is configured", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EMAIL_PROVIDER", "resend");
    const x = await setup();
    const created = await invite(x);
    const jobs = await scheduled(x.t);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.name).toBe("emailActions:sendInvitationEmail");
    expect(jobs[0]!.args[0]).toMatchObject({
      recipientEmail: "ana@example.com",
      role: "member",
      invitationId: created.invitationId,
      token: created.token,
    });
    expect(jobs[0]!.args[0].inviterName).not.toBe("");
    expect(jobs[0]!.args[0].workspaceName).not.toBe("");
  });

  it("sendInvitationEmail posts the message through the configured provider", async () => {
    // Fake timers hold the job `createInvitation` schedules; the test calls the action itself.
    vi.useFakeTimers();
    const fetchImpl = mockFetch(200, { id: "msg_1" });
    vi.stubGlobal("fetch", fetchImpl);
    vi.stubEnv("EMAIL_PROVIDER", "resend");
    vi.stubEnv("RESEND_API_KEY", RESEND_KEY);
    vi.stubEnv("MAIL_FROM", "Rumik <no-reply@rumik.dev>");
    vi.stubEnv("SITE_URL", "https://rumik.dev");
    const x = await setup();
    const { t } = x;
    const { invitationId } = await invite(x);
    await t.action(internal.emailActions.sendInvitationEmail, {
      recipientEmail: "ana@example.com",
      workspaceName: "Acme",
      inviterName: "Olivia",
      role: "member",
      invitationId,
      token: "tok_1",
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const body = JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body));
    expect(body.to).toBe("ana@example.com");
    expect(body.text).toContain("https://rumik.dev/invite/tok_1");
  });

  it("sendInvitationEmail fails closed on a misconfigured provider without sending", async () => {
    // Fake timers hold the job `createInvitation` schedules; the test calls the action itself.
    vi.useFakeTimers();
    const fetchImpl = mockFetch(200, {});
    vi.stubGlobal("fetch", fetchImpl);
    vi.stubEnv("EMAIL_PROVIDER", "resend");
    vi.stubEnv("MAIL_FROM", "Rumik <no-reply@rumik.dev>");
    vi.stubEnv("SITE_URL", "https://rumik.dev");
    const x = await setup();
    const { t } = x;
    const { invitationId } = await invite(x);
    await expect(
      t.action(internal.emailActions.sendInvitationEmail, {
        recipientEmail: "ana@example.com",
        workspaceName: "Acme",
        inviterName: "Olivia",
        role: "member",
        invitationId,
        token: "tok_1",
      }),
    ).rejects.toThrow(/RESEND_API_KEY/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  describe("sendInvitationEmail re-checks the invitation before sending", () => {
    async function armed() {
      // Fake timers hold the job `createInvitation` schedules, so the test sends by hand.
      vi.useFakeTimers();
      const fetchImpl = mockFetch(200, { id: "msg_1" });
      vi.stubGlobal("fetch", fetchImpl);
      vi.stubEnv("EMAIL_PROVIDER", "resend");
      vi.stubEnv("RESEND_API_KEY", RESEND_KEY);
      vi.stubEnv("MAIL_FROM", "Rumik <no-reply@rumik.dev>");
      vi.stubEnv("SITE_URL", "https://rumik.dev");
      const x = await setup();
      const created = await invite(x);
      const send = (invitationId: string) =>
        x.t.action(internal.emailActions.sendInvitationEmail, {
          recipientEmail: "ana@example.com",
          workspaceName: "Acme",
          inviterName: "Olivia",
          role: "member",
          invitationId,
          token: created.token,
        });
      return { ...x, created, fetchImpl, send };
    }

    it("skips a revoked invitation", async () => {
      const x = await armed();
      await x.olivia.mutation(api.invitations.revokeInvitation, {
        ...x.w,
        invitationId: x.created.invitationId,
      });
      await x.send(x.created.invitationId);
      expect(x.fetchImpl).not.toHaveBeenCalled();
    });

    it("skips an invitation superseded by a newer one for the same email", async () => {
      const x = await armed();
      const newer = await invite(x);
      await x.send(x.created.invitationId);
      expect(x.fetchImpl).not.toHaveBeenCalled();
      await x.send(newer.invitationId);
      expect(x.fetchImpl).toHaveBeenCalledOnce();
    });

    it("skips an accepted invitation", async () => {
      const x = await armed();
      const ana = x.t.withIdentity(identityFor("ana@example.com"));
      await ana.mutation(api.invitations.acceptInvitation, { token: x.created.token });
      await x.send(x.created.invitationId);
      expect(x.fetchImpl).not.toHaveBeenCalled();
    });

    it("skips an expired invitation and an unknown id", async () => {
      const x = await armed();
      await x.t.run(async (ctx) => {
        const row = (await ctx.db.query("invitations").collect())[0]!;
        await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
      });
      await x.send(x.created.invitationId);
      await x.send("no-such-invitation");
      expect(x.fetchImpl).not.toHaveBeenCalled();
    });

    it("sends a live invitation", async () => {
      const x = await armed();
      await x.send(x.created.invitationId);
      expect(x.fetchImpl).toHaveBeenCalledOnce();
    });
  });
});

describe("sendTestEmail governance", () => {
  it("lets the owner schedule a test email to their own address", async () => {
    vi.useFakeTimers();
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const result = await olivia.mutation(api.emailActions.sendTestEmail, {
      workspaceId: s.workspaceId,
    });
    expect(result).toEqual({ to: "olivia@example.com" });
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.map((job) => job.name)).toEqual(["emailActions:sendMessage"]);
    expect(jobs[0]!.args[0]).toMatchObject({ to: "olivia@example.com" });
  });

  it("refuses an admin and a regular member", async () => {
    vi.useFakeTimers();
    const t = newTest();
    const s = await seedWorkspace(t);
    for (const person of [s.carol, s.alice]) {
      await expect(
        t.withIdentity(person.identity).mutation(api.emailActions.sendTestEmail, {
          workspaceId: s.workspaceId,
        }),
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    }
    expect(await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
  });

  it("refuses an agent delegated by the owner, with reason agent", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
    });
    const { requireTestEmailRecipient } = await import("../convex/model/emailTest");
    const outcome = await runAsAgent(t, keyHash, async (ctx) => {
      try {
        requireTestEmailRecipient(ctx, ctx.access, {});
        return "did not throw";
      } catch (error) {
        return (error as { data?: unknown }).data;
      }
    });
    expect(outcome).toMatchObject({ code: "FORBIDDEN", reason: "agent" });
  });
});
