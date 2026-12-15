/**
 * Outbound email for the Convex deployment: a pluggable sender (`none`, `cloudflare`, `resend`) and
 * the pure builders of the two messages the server sends. Everything here is pure or takes its
 * `fetch` as a parameter, so it runs under plain Vitest. The deployment variables are documented in
 * `docs/features/env-config.md`; the decision lives in `docs/features/auth.md`.
 */

export const EMAIL_PROVIDERS = ["none", "cloudflare", "resend"] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];

export type EmailConfig =
  | { provider: "none" }
  | { provider: "cloudflare"; accountId: string; apiToken: string; from: string }
  | { provider: "resend"; apiKey: string; from: string };

export type EmailMessage = { to: string; subject: string; text: string; html?: string };

export type EmailSender = {
  provider: EmailProvider;
  send(message: EmailMessage): Promise<void>;
};

type Env = Record<string, string | undefined>;

function required(env: Env, name: string, provider: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} is not set on this Convex deployment, but EMAIL_PROVIDER is "${provider}". Run \`bunx convex env set ${name} <value>\`; see docs/features/env-config.md.`,
    );
  }
  return value;
}

/** True when the provider is one that sends real mail (the raw, unvalidated `EMAIL_PROVIDER`). */
export function emailProviderSends(env: Env): boolean {
  const provider = env.EMAIL_PROVIDER?.trim().toLowerCase();
  return provider === "cloudflare" || provider === "resend";
}

/**
 * Pure. Reads `EMAIL_PROVIDER` and the variables that provider needs. Unset or blank is `none`
 * (console logging, the behavior before the adapter existed). A known provider with a missing
 * variable, or an unknown provider, throws an error that names the variable or the supported
 * values and never contains a variable's value.
 */
export function readEmailConfig(env: Env): EmailConfig {
  const raw = env.EMAIL_PROVIDER?.trim().toLowerCase() ?? "";
  if (raw === "" || raw === "none") return { provider: "none" };
  if (raw === "cloudflare") {
    return {
      provider: "cloudflare",
      accountId: required(env, "CF_ACCOUNT_ID", raw),
      apiToken: required(env, "CF_EMAIL_API_TOKEN", raw),
      from: required(env, "MAIL_FROM", raw),
    };
  }
  if (raw === "resend") {
    return {
      provider: "resend",
      apiKey: required(env, "RESEND_API_KEY", raw),
      from: required(env, "MAIL_FROM", raw),
    };
  }
  throw new Error(
    `EMAIL_PROVIDER has an unsupported value. Supported providers: ${EMAIL_PROVIDERS.join(" | ")}; see docs/features/env-config.md.`,
  );
}

/** A failed send. The message never holds the API token or key. */
export class EmailSendError extends Error {
  readonly provider: EmailProvider;
  readonly status: number | undefined;
  constructor(provider: EmailProvider, message: string, status?: number) {
    super(message);
    this.name = "EmailSendError";
    this.provider = provider;
    this.status = status;
  }
}

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  return out;
}

/** The provider's error text when the body is JSON with a recognizable message, else "". */
function describeBody(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.errors)) {
    return record.errors
      .map((entry) => {
        if (typeof entry !== "object" || entry === null) return "";
        const { code, message } = entry as { code?: unknown; message?: unknown };
        return [code, message].filter((part) => part !== undefined).join(" ");
      })
      .filter(Boolean)
      .join("; ");
  }
  if (typeof record.message === "string") return record.message;
  return "";
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function postJson(
  provider: "cloudflare" | "resend",
  fetchImpl: typeof fetch,
  url: string,
  secret: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "request failed";
    throw new EmailSendError(provider, `${provider} request failed: ${redact(reason, [secret])}`);
  }
  const body = await readJson(response);
  if (!response.ok) {
    const detail = redact(describeBody(body), [secret]);
    throw new EmailSendError(
      provider,
      `${provider} rejected the message with HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      response.status,
    );
  }
  return body;
}

/** `none` logs the message and sends no network traffic. */
function noneSender(): EmailSender {
  return {
    provider: "none",
    async send({ to, subject, text }) {
      console.log(`[email] (EMAIL_PROVIDER is none) to ${to}: ${subject}\n${text}`);
    },
  };
}

function cloudflareSender(
  config: Extract<EmailConfig, { provider: "cloudflare" }>,
  fetchImpl: typeof fetch,
): EmailSender {
  const url = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/email/sending/send`;
  return {
    provider: "cloudflare",
    async send({ to, subject, text, html }) {
      const body = await postJson("cloudflare", fetchImpl, url, config.apiToken, {
        from: config.from,
        to,
        subject,
        text,
        ...(html === undefined ? {} : { html }),
      });
      const envelope = body as { success?: unknown } | undefined;
      if (envelope?.success === false) {
        const detail = redact(describeBody(body), [config.apiToken]);
        throw new EmailSendError(
          "cloudflare",
          `cloudflare reported failure${detail ? `: ${detail}` : ""}`,
        );
      }
    },
  };
}

function resendSender(
  config: Extract<EmailConfig, { provider: "resend" }>,
  fetchImpl: typeof fetch,
): EmailSender {
  return {
    provider: "resend",
    async send({ to, subject, text, html }) {
      await postJson("resend", fetchImpl, "https://api.resend.com/emails", config.apiKey, {
        from: config.from,
        to,
        subject,
        text,
        ...(html === undefined ? {} : { html }),
      });
    },
  };
}

export function createEmailSender(
  config: EmailConfig,
  fetchImpl: typeof fetch = fetch,
): EmailSender {
  switch (config.provider) {
    case "none":
      return noneSender();
    case "cloudflare":
      return cloudflareSender(config, fetchImpl);
    case "resend":
      return resendSender(config, fetchImpl);
  }
}

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

function htmlPage(paragraphs: string[], url: string, action: string): string {
  const body = paragraphs.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  return `<div style="font-family:sans-serif;font-size:15px;line-height:1.5">${body}<p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p></div>`;
}

export function buildVerificationEmail(input: { email: string; url: string }): EmailMessage {
  const lines = ["Confirm your email address to finish creating your Rumik account."];
  return {
    to: input.email,
    subject: "Verify your email for Rumik",
    text: `${lines[0]}\n\n${input.url}\n\nIf you did not create an account, ignore this message.`,
    html: htmlPage(
      [...lines, "If you did not create an account, ignore this message."],
      input.url,
      "Verify email",
    ),
  };
}

/**
 * The link in an invitation. With `convexSiteUrl` set and different from `siteUrl`, the link names
 * the server it belongs to (`/join?server=...&token=...`, for a web app that serves several
 * servers); otherwise it is the web app's own `/invite/<token>` page. Pure; no trailing slashes.
 */
export function buildInviteUrl(input: {
  siteUrl: string;
  convexSiteUrl?: string;
  token: string;
}): string {
  const siteUrl = input.siteUrl.replace(/\/+$/, "");
  const convexSiteUrl = input.convexSiteUrl?.replace(/\/+$/, "");
  if (convexSiteUrl !== undefined && convexSiteUrl !== "" && convexSiteUrl !== siteUrl) {
    return `${siteUrl}/join?server=${encodeURIComponent(convexSiteUrl)}&token=${input.token}`;
  }
  return `${siteUrl}/invite/${input.token}`;
}

/** Member-chosen names go into a plain-text body and a subject: one line each, never a spoofed extra line. */
const oneLine = (value: string): string => value.replace(/[\r\n]+/g, " ").trim();

export function buildInvitationEmail(input: {
  workspaceName: string;
  inviterName: string;
  role: string;
  inviteUrl: string;
  recipientEmail: string;
}): EmailMessage {
  const inviterName = oneLine(input.inviterName);
  const workspaceName = oneLine(input.workspaceName);
  const inviter = inviterName === "" ? "A teammate" : inviterName;
  const headline = `${inviter} invited you to join ${workspaceName} on Rumik as ${input.role}.`;
  const note = `This invitation is for ${input.recipientEmail}, can be used once and expires in 7 days.`;
  return {
    to: input.recipientEmail,
    subject: `${inviter} invited you to ${workspaceName} on Rumik`,
    text: `${headline}\n\nAccept the invitation:\n${input.inviteUrl}\n\n${note}`,
    html: htmlPage([headline, note], input.inviteUrl, "Accept invitation"),
  };
}
