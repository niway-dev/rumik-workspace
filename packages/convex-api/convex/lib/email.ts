/**
 * Outbound email for the Convex deployment: Kaipu-style provider/service abstraction (`none`,
 * `cloudflare`, `resend`), structured PII-safe errors, and pure builders for every transactional
 * template. Everything here is pure or takes `fetch` as a parameter, so it runs under plain Vitest.
 * The deployment variables are documented in `docs/features/env-config.md`; the decision lives in
 * `docs/features/auth.md`.
 */

export const EMAIL_PROVIDERS = ["none", "cloudflare", "resend"] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];

export const EMAIL_TEMPLATE_VALUES = {
  VERIFY_EMAIL: "verify-email",
  RESET_PASSWORD: "reset-password",
  INVITATION: "invitation",
  TEST_EMAIL: "test-email",
} as const;

export type EmailTemplate = (typeof EMAIL_TEMPLATE_VALUES)[keyof typeof EMAIL_TEMPLATE_VALUES];

export type EmailConfig =
  | { provider: "none" }
  | {
      provider: "cloudflare";
      accountId: string;
      apiToken: string;
      from: string;
      replyTo?: string;
    }
  | {
      provider: "resend";
      apiKey: string;
      from: string;
      replyTo?: string;
    };

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
};

export type ProviderEmailMessage = EmailMessage & {
  from: string;
};

export type EmailSendResult = {
  /** Provider-assigned message id when returned, for matching against provider logs. */
  id?: string;
};

export interface IEmailProvider {
  readonly name: EmailProvider;
  send(message: ProviderEmailMessage): Promise<EmailSendResult>;
}

export type EmailSender = {
  provider: EmailProvider;
  send(message: EmailMessage): Promise<EmailSendResult>;
};

export type EmailFailure = {
  provider: EmailProvider;
  code: string;
  detail: string;
  from: string;
  toDomain: string;
  status?: number;
  template?: EmailTemplate;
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

function optionalTrimmed(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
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
  const replyTo = optionalTrimmed(env, "MAIL_REPLY_TO");
  if (raw === "cloudflare") {
    return {
      provider: "cloudflare",
      accountId: required(env, "CF_ACCOUNT_ID", raw),
      apiToken: required(env, "CF_EMAIL_API_TOKEN", raw),
      from: required(env, "MAIL_FROM", raw),
      ...(replyTo ? { replyTo } : {}),
    };
  }
  if (raw === "resend") {
    return {
      provider: "resend",
      apiKey: required(env, "RESEND_API_KEY", raw),
      from: required(env, "MAIL_FROM", raw),
      ...(replyTo ? { replyTo } : {}),
    };
  }
  throw new Error(
    `EMAIL_PROVIDER has an unsupported value. Supported providers: ${EMAIL_PROVIDERS.join(" | ")}; see docs/features/env-config.md.`,
  );
}

/** The recipient's domain only — safe for structured logs without writing user email PII. */
export function recipientDomain(address: string): string {
  const trimmed = address.trim();
  const angleMatch = /<([^<>]+)>/.exec(trimmed);
  const bare = angleMatch?.[1]?.trim() ?? trimmed;
  const at = bare.lastIndexOf("@");
  return at > -1 && at < bare.length - 1 ? bare.slice(at + 1).toLowerCase() : "unknown";
}

const EMAIL_ADDRESS_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Replaces every email address in `text` with `[redacted-email]`: the addresses in `known` (the
 * recipient handed to `send()`, in whatever form a provider may echo it back) and anything that
 * looks like an address. Provider error bodies often echo the recipient, and logs must never hold
 * recipient PII (only the domain is kept, in `toDomain`). Pure and idempotent.
 */
export function scrubEmailAddresses(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const address of known) {
    const bare = (/<([^<>]+)>/.exec(address)?.[1] ?? address).trim();
    if (bare) out = out.split(bare).join("[redacted-email]");
  }
  return out.replace(EMAIL_ADDRESS_PATTERN, "[redacted-email]");
}

function formatFailure(failure: EmailFailure): string {
  const status = failure.status === undefined ? "" : ` (HTTP ${failure.status})`;
  const template = failure.template ? ` [${failure.template}]` : "";
  const detail = failure.detail ? `: ${failure.detail}` : "";
  return (
    `${failure.provider} ${failure.code}${status}${template}${detail} ` +
    `(from=${failure.from} to=@${failure.toDomain})`
  );
}

/** A failed send. The message and structured failure never hold an API token or recipient PII. */
export class EmailSendError extends Error {
  readonly failure: EmailFailure;
  readonly provider: EmailProvider;
  readonly status: number | undefined;

  constructor(failure: EmailFailure) {
    // Backstop: whatever a call site passes, no address survives in the message or the fields.
    const safe: EmailFailure = { ...failure, detail: scrubEmailAddresses(failure.detail) };
    super(formatFailure(safe));
    this.name = "EmailSendError";
    this.failure = safe;
    this.provider = safe.provider;
    this.status = safe.status;
  }

  /** Re-stamp with the template once it is known, on the way up the stack. */
  withTemplate(template: EmailTemplate): EmailSendError {
    return new EmailSendError({ ...this.failure, template });
  }
}

/** Describe any thrown value for a single-line log summary plus structured fields. */
export function describeEmailFailure(err: unknown): {
  summary: string;
  fields: Record<string, unknown>;
} {
  if (err instanceof EmailSendError) {
    return { summary: err.message, fields: { ...err.failure } };
  }
  if (err instanceof Error) {
    const detail = scrubEmailAddresses(err.message);
    return {
      summary: `${err.name}: ${detail}`,
      fields: { errorName: err.name, detail },
    };
  }
  const detail = scrubEmailAddresses(String(err));
  return { summary: detail, fields: { detail } };
}

function redact(text: string, secrets: string[], recipients: string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  return scrubEmailAddresses(out, recipients);
}

/**
 * Cloudflare Email Service REST API expects either a bare email string (`"no-reply@rumik.dev"`)
 * or `{ address, name }` when a display name is present — unlike Resend, which takes RFC 5322
 * `"Rumik <no-reply@rumik.dev>"`. Parsing `"Name <addr>"` here keeps one `MAIL_FROM` value
 * portable across both providers.
 */
export function parseCloudflareAddress(raw: string): string | { address: string; name: string } {
  const trimmed = raw.trim();
  const match = /^(.*?)<([^<>]+)>$/.exec(trimmed);
  if (!match) return trimmed;
  const address = match[2]!.trim();
  const name = match[1]!
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .trim();
  return name ? { address, name } : address;
}

function extractCloudflareError(body: unknown): { code?: string; detail: string } {
  if (typeof body !== "object" || body === null) return { detail: "" };
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.errors)) {
    let firstCode: string | undefined;
    const parts = record.errors
      .map((entry) => {
        if (typeof entry !== "object" || entry === null) return "";
        const { code, message } = entry as { code?: unknown; message?: unknown };
        if (firstCode === undefined && code !== undefined && code !== null) {
          firstCode = String(code);
        }
        return [code, message].filter((part) => part !== undefined).join(" ");
      })
      .filter(Boolean);
    if (parts.length > 0) return { code: firstCode, detail: parts.join("; ") };
  }
  if (typeof record.message === "string") return { detail: record.message };
  return { detail: "" };
}

function extractResendError(body: unknown): { code?: string; detail: string } {
  if (typeof body !== "object" || body === null) return { detail: "" };
  const record = body as Record<string, unknown>;
  const code =
    typeof record.name === "string" && record.name.trim() ? record.name.trim() : undefined;
  const detail = typeof record.message === "string" ? record.message : "";
  return { code, detail };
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
  meta: { from: string; to: string },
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
    throw new EmailSendError({
      provider,
      code: "network_error",
      detail: redact(reason, [secret], [meta.to]),
      from: meta.from,
      toDomain: recipientDomain(meta.to),
    });
  }
  const body = await readJson(response);
  if (!response.ok) {
    const parsed =
      provider === "cloudflare" ? extractCloudflareError(body) : extractResendError(body);
    throw new EmailSendError({
      provider,
      code: parsed.code ?? `http_${response.status}`,
      detail: redact(parsed.detail || `rejected with HTTP ${response.status}`, [secret], [meta.to]),
      from: meta.from,
      toDomain: recipientDomain(meta.to),
      status: response.status,
    });
  }
  return body;
}

export class ConsoleEmailProvider implements IEmailProvider {
  readonly name = "none" as const;

  async send(message: ProviderEmailMessage): Promise<EmailSendResult> {
    console.log(
      `[email] (EMAIL_PROVIDER is none) to ${message.to}: ${message.subject}\n${message.text}`,
    );
    return {};
  }
}

export class CloudflareEmailProvider implements IEmailProvider {
  readonly name = "cloudflare" as const;
  private readonly url: string;

  constructor(
    private readonly accountId: string,
    private readonly apiToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/email/sending/send`;
  }

  async send(message: ProviderEmailMessage): Promise<EmailSendResult> {
    const payload: Record<string, unknown> = {
      from: parseCloudflareAddress(message.from),
      to: message.to,
      subject: message.subject,
      text: message.text,
      ...(message.html === undefined ? {} : { html: message.html }),
      ...(message.replyTo ? { reply_to: parseCloudflareAddress(message.replyTo) } : {}),
    };
    const body = await postJson("cloudflare", this.fetchImpl, this.url, this.apiToken, payload, {
      from: message.from,
      to: message.to,
    });
    const envelope = body as
      | {
          success?: unknown;
          result?: {
            message_id?: unknown;
            delivered?: unknown;
            queued?: unknown;
            permanent_bounces?: unknown;
            suppressed_recipients?: unknown;
          };
        }
      | undefined;
    if (envelope?.success === false) {
      const parsed = extractCloudflareError(body);
      throw new EmailSendError({
        provider: this.name,
        code: parsed.code ?? "cloudflare_error",
        detail: redact(
          parsed.detail || "cloudflare reported failure",
          [this.apiToken],
          [message.to],
        ),
        from: message.from,
        toDomain: recipientDomain(message.to),
      });
    }
    const result = envelope?.result;
    if (result && typeof result === "object") {
      const delivered = Array.isArray(result.delivered) ? result.delivered.length : 0;
      const queued = Array.isArray(result.queued) ? result.queued.length : 0;
      const bounced = Array.isArray(result.permanent_bounces) ? result.permanent_bounces.length : 0;
      const suppressed = Array.isArray(result.suppressed_recipients)
        ? result.suppressed_recipients.length
        : 0;
      if (delivered === 0 && queued === 0 && (bounced > 0 || suppressed > 0)) {
        const reason =
          bounced > 0 ? "recipient permanently bounced" : "recipient suppressed by provider";
        throw new EmailSendError({
          provider: this.name,
          code: bounced > 0 ? "permanent_bounce" : "recipient_suppressed",
          detail: reason,
          from: message.from,
          toDomain: recipientDomain(message.to),
        });
      }
      if (typeof result.message_id === "string" && result.message_id.trim()) {
        return { id: result.message_id };
      }
    }
    return {};
  }
}

export class ResendEmailProvider implements IEmailProvider {
  readonly name = "resend" as const;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(message: ProviderEmailMessage): Promise<EmailSendResult> {
    const payload: Record<string, unknown> = {
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      ...(message.html === undefined ? {} : { html: message.html }),
      ...(message.replyTo ? { reply_to: message.replyTo } : {}),
    };
    const body = await postJson(
      "resend",
      this.fetchImpl,
      "https://api.resend.com/emails",
      this.apiKey,
      payload,
      { from: message.from, to: message.to },
    );
    const id = (body as { id?: unknown } | undefined)?.id;
    return typeof id === "string" && id.trim() ? { id } : {};
  }
}

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** Rendered as the mark in every email header; the PNG is served from the web app's `public/brand`. */
const EMAIL_LOGO_PATH = "/brand/rumik-mark-email.png";

const FONT_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";

/**
 * Branded HTML shell for transactional mail: a logo header, one card, and a footer. Table-based
 * with inline styles, since mail clients ignore stylesheets. `siteUrl` is the web origin that
 * serves the logo; without it (or blank) the header shows the wordmark alone, because a relative or
 * unknown image would be a broken box. `url` and `action` add the call-to-action button and the
 * raw link beneath it.
 */
function htmlPage(input: {
  heading: string;
  paragraphs: string[];
  siteUrl?: string;
  url?: string;
  action?: string;
}): string {
  const origin = input.siteUrl?.trim().replace(/\/+$/, "") ?? "";
  const logo = origin
    ? `<td style="width:28px;padding:0 10px 0 0;vertical-align:middle"><img src="${escapeHtml(`${origin}${EMAIL_LOGO_PATH}`)}" width="28" height="28" alt="Rumik" style="display:block;border:0;width:28px;height:28px"></td>`
    : "";
  const header =
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>` +
    `${logo}<td style="vertical-align:middle"><span style="font-size:16px;font-weight:600;color:#181816;letter-spacing:-0.01em">Rumik</span></td>` +
    `</tr></table>` +
    `<div style="height:0;border-top:1px solid #ecebe6;margin:24px 0;font-size:0;line-height:0">&nbsp;</div>`;
  const heading = `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;font-weight:600;color:#181816">${escapeHtml(input.heading)}</h1>`;
  const body = input.paragraphs
    .map(
      (line) =>
        `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#3d3d39">${escapeHtml(line)}</p>`,
    )
    .join("");
  const cta =
    input.url && input.action
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:20px 0 24px"><tr>` +
        `<td bgcolor="#181816" style="background:#181816;border-radius:8px"><a href="${escapeHtml(input.url)}" style="display:inline-block;padding:12px 20px;background:#181816;color:#ffffff;text-decoration:none;border-radius:8px;font-size:15px;font-weight:600">${escapeHtml(input.action)}</a></td>` +
        `</tr></table>` +
        `<p style="margin:0 0 6px;font-size:13px;line-height:1.6;color:#3d3d39">Or paste this link into your browser:</p>` +
        `<p style="margin:0 0 12px;font-size:12px;line-height:1.5;color:#77756e;word-break:break-all">${escapeHtml(input.url)}</p>`
      : "";
  const card =
    `<table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:520px;border-collapse:separate">` +
    `<tr><td style="background:#ffffff;border:1px solid #e7e5df;border-radius:12px;padding:32px;font-family:${FONT_STACK};color:#3d3d39">` +
    `${header}${heading}${body}${cta}` +
    `</td></tr></table>`;
  const footer =
    `<table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:520px;border-collapse:collapse">` +
    `<tr><td align="center" style="padding:16px 8px 0;font-family:${FONT_STACK};font-size:12px;line-height:1.6;color:#8a877e">` +
    `Rumik · Local-first workspace for docs, specs and issues<br>` +
    `You received this because someone used this address on Rumik.` +
    `</td></tr></table>`;
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background:#f4f4f2">` +
    `<tr><td align="center" style="padding:32px 16px;background:#f4f4f2">${card}${footer}</td></tr>` +
    `</table>`
  );
}

export function buildVerificationEmail(input: {
  email: string;
  url: string;
  siteUrl?: string;
}): EmailMessage {
  const intro = "Confirm your email address to finish creating your Rumik account.";
  const note = "If you did not create a Rumik account, you can safely ignore this message.";
  return {
    to: input.email,
    subject: "Verify your email for Rumik",
    text: `${intro}\n\n${input.url}\n\n${note}`,
    html: htmlPage({
      heading: "Verify your email",
      paragraphs: [intro, note],
      siteUrl: input.siteUrl,
      url: input.url,
      action: "Verify email",
    }),
  };
}

export function buildPasswordResetEmail(input: {
  email: string;
  url: string;
  siteUrl?: string;
}): EmailMessage {
  const intro = "We received a request to reset the password for your Rumik account.";
  const note = "If you did not request a password reset, you can safely ignore this message.";
  return {
    to: input.email,
    subject: "Reset your Rumik password",
    text: `${intro}\n\nReset password:\n${input.url}\n\n${note}`,
    html: htmlPage({
      heading: "Reset your password",
      paragraphs: [intro, note],
      siteUrl: input.siteUrl,
      url: input.url,
      action: "Reset password",
    }),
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
  siteUrl?: string;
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
    html: htmlPage({
      heading: `Join ${input.workspaceName}`,
      paragraphs: [headline, note],
      siteUrl: input.siteUrl,
      url: input.inviteUrl,
      action: "Accept invitation",
    }),
  };
}

export function buildTestEmail(input: {
  to: string;
  provider: EmailProvider;
  siteUrl?: string;
}): EmailMessage {
  const line = `This is a test email from your Rumik server (${input.provider}). Email delivery is configured.`;
  return {
    to: input.to,
    subject: "Rumik test email",
    text: line,
    html: htmlPage({
      heading: "Rumik email is working",
      paragraphs: [line],
      siteUrl: input.siteUrl,
    }),
  };
}

export type TemplateDataMap = {
  /** `siteUrl` (the web origin) is optional: without it the email shows the wordmark, not the logo. */
  [EMAIL_TEMPLATE_VALUES.VERIFY_EMAIL]: { url: string; siteUrl?: string };
  [EMAIL_TEMPLATE_VALUES.RESET_PASSWORD]: { url: string; siteUrl?: string };
  [EMAIL_TEMPLATE_VALUES.INVITATION]: {
    workspaceName: string;
    inviterName: string;
    role: string;
    inviteUrl: string;
    siteUrl?: string;
  };
  [EMAIL_TEMPLATE_VALUES.TEST_EMAIL]: { provider: EmailProvider; siteUrl?: string };
};

export class EmailService {
  constructor(
    readonly provider: IEmailProvider,
    readonly from: string,
    private readonly options: { replyTo?: string } = {},
  ) {}

  async sendRaw(message: EmailMessage, template?: EmailTemplate): Promise<EmailSendResult> {
    const replyTo = message.replyTo ?? this.options.replyTo;
    const envelope: ProviderEmailMessage = {
      ...message,
      from: this.from,
      ...(replyTo ? { replyTo } : {}),
    };
    try {
      return await this.provider.send(envelope);
    } catch (err) {
      throw template && err instanceof EmailSendError ? err.withTemplate(template) : err;
    }
  }

  async sendEmail<T extends EmailTemplate>(
    template: T,
    to: string,
    data: TemplateDataMap[T],
  ): Promise<EmailSendResult> {
    let message: EmailMessage;
    switch (template) {
      case EMAIL_TEMPLATE_VALUES.VERIFY_EMAIL: {
        const d = data as TemplateDataMap[typeof EMAIL_TEMPLATE_VALUES.VERIFY_EMAIL];
        message = buildVerificationEmail({ email: to, url: d.url, siteUrl: d.siteUrl });
        break;
      }
      case EMAIL_TEMPLATE_VALUES.RESET_PASSWORD: {
        const d = data as TemplateDataMap[typeof EMAIL_TEMPLATE_VALUES.RESET_PASSWORD];
        message = buildPasswordResetEmail({ email: to, url: d.url, siteUrl: d.siteUrl });
        break;
      }
      case EMAIL_TEMPLATE_VALUES.INVITATION: {
        const d = data as TemplateDataMap[typeof EMAIL_TEMPLATE_VALUES.INVITATION];
        message = buildInvitationEmail({
          recipientEmail: to,
          workspaceName: d.workspaceName,
          inviterName: d.inviterName,
          role: d.role,
          inviteUrl: d.inviteUrl,
          siteUrl: d.siteUrl,
        });
        break;
      }
      case EMAIL_TEMPLATE_VALUES.TEST_EMAIL: {
        const d = data as TemplateDataMap[typeof EMAIL_TEMPLATE_VALUES.TEST_EMAIL];
        message = buildTestEmail({ to, provider: d.provider, siteUrl: d.siteUrl });
        break;
      }
    }
    return this.sendRaw(message, template);
  }
}

export function createEmailService(
  config: EmailConfig,
  fetchImpl: typeof fetch = fetch,
): EmailService {
  switch (config.provider) {
    case "none":
      return new EmailService(new ConsoleEmailProvider(), "none");
    case "cloudflare":
      return new EmailService(
        new CloudflareEmailProvider(config.accountId, config.apiToken, fetchImpl),
        config.from,
        config.replyTo ? { replyTo: config.replyTo } : {},
      );
    case "resend":
      return new EmailService(
        new ResendEmailProvider(config.apiKey, fetchImpl),
        config.from,
        config.replyTo ? { replyTo: config.replyTo } : {},
      );
  }
}

export function createEmailSender(
  config: EmailConfig,
  fetchImpl: typeof fetch = fetch,
): EmailSender {
  const service = createEmailService(config, fetchImpl);
  return {
    provider: config.provider,
    send: (message) => service.sendRaw(message),
  };
}
