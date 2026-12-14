import { ByocError } from "./errors";
import { validateServerOrigin } from "./origin";
import { hasControlChars } from "./text";

export type EmailConfig =
  | { provider: "none" }
  | { provider: "cloudflare"; accountId: string; apiToken: string; from: string }
  | { provider: "resend"; apiKey: string; from: string };

/** What the 3-step "Setup Your Cloud" wizard collects. Every field is checked at run time. */
export type ByocConfig = {
  /** Step 2: from `generateAuthSecret()`, or the value being rotated in. */
  authSecret?: string;
  /** Step 2: the deployment's `convexSiteUrl`, or the owner's custom web origin. */
  siteUrl?: string;
  /** Step 2: omit to leave the deployment's email variables alone. */
  email?: EmailConfig;
  /** Step 3: both fields or neither. */
  google?: { clientId?: string; clientSecret?: string };
};

/** The Convex deployment variables to set, by name. Values include secrets: never log this object. */
export type ByocEnvVars = Record<string, string>;

const SECRET_PATTERN = /^[A-Za-z0-9_-]{43,}$/;
const MAX_VALUE_LENGTH = 4096;

function invalidField(field: string, reason: string): ByocError {
  // Field name and a static reason only: the value is never part of the message.
  return new ByocError("INVALID_FIELD", `${field} ${reason}.`, { field });
}

/** A non-blank single-line string, trimmed; `MISSING_FIELD` when absent, `INVALID_FIELD` when unusable. */
function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ByocError("MISSING_FIELD", `${field} is required.`, { field });
  }
  const text = value.trim();
  if (text.length > MAX_VALUE_LENGTH) throw invalidField(field, "is too long");
  if (hasControlChars(text)) throw invalidField(field, "has control characters");
  return text;
}

function blank(value: unknown): boolean {
  return (
    value === undefined || value === null || (typeof value === "string" && value.trim() === "")
  );
}

/**
 * Validates the wizard's answers and builds the exact variable set to push to the customer's
 * Convex deployment (`BETTER_AUTH_SECRET`, `SITE_URL`, optionally `EMAIL_PROVIDER` with the
 * provider's variables, optionally `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`).
 *
 * Fails closed with a `ByocError` naming the field and never its value: a missing required field,
 * a weak secret (under 43 base64url characters), a `SITE_URL` that is not an accepted origin, an
 * unknown email provider, or half of the Google pair.
 */
export function buildByocEnvVars(config: ByocConfig): ByocEnvVars {
  if (typeof config !== "object" || config === null) {
    throw new ByocError("INVALID_INPUT", "The setup configuration is missing.");
  }
  const authSecret = requiredText(config.authSecret, "authSecret");
  if (!SECRET_PATTERN.test(authSecret)) {
    throw invalidField("authSecret", "must be at least 43 base64url characters (256 bits)");
  }
  const siteUrlText = requiredText(config.siteUrl, "siteUrl");
  const siteUrl = validateSiteUrl(siteUrlText);

  const vars: ByocEnvVars = { BETTER_AUTH_SECRET: authSecret, SITE_URL: siteUrl };

  const email = config.email;
  if (email !== undefined) {
    if (typeof email !== "object" || email === null) throw invalidField("email", "is not valid");
    switch (email.provider) {
      case "none":
        vars.EMAIL_PROVIDER = "none";
        break;
      case "cloudflare":
        vars.EMAIL_PROVIDER = "cloudflare";
        vars.CF_ACCOUNT_ID = requiredText(email.accountId, "email.accountId");
        vars.CF_EMAIL_API_TOKEN = requiredText(email.apiToken, "email.apiToken");
        vars.MAIL_FROM = requiredText(email.from, "email.from");
        break;
      case "resend":
        vars.EMAIL_PROVIDER = "resend";
        vars.RESEND_API_KEY = requiredText(email.apiKey, "email.apiKey");
        vars.MAIL_FROM = requiredText(email.from, "email.from");
        break;
      default:
        throw invalidField("email.provider", "must be none, cloudflare or resend");
    }
  }

  const google = config.google;
  if (google !== undefined) {
    if (typeof google !== "object" || google === null) throw invalidField("google", "is not valid");
    const hasId = !blank(google.clientId);
    const hasSecret = !blank(google.clientSecret);
    if (hasId || hasSecret) {
      vars.GOOGLE_CLIENT_ID = requiredText(google.clientId, "google.clientId");
      vars.GOOGLE_CLIENT_SECRET = requiredText(google.clientSecret, "google.clientSecret");
    }
  }
  return vars;
}

/** `SITE_URL` accepts the same origins as a server URL; the stored value is the normalized origin. */
function validateSiteUrl(value: string): string {
  try {
    return validateServerOrigin(value).origin;
  } catch (error) {
    if (error instanceof ByocError) throw invalidField("siteUrl", "is not an accepted origin");
    throw error;
  }
}

/** The variable names that hold secrets: these values must never reach a log, an error or the UI. */
export const SECRET_ENV_VAR_NAMES: readonly string[] = [
  "BETTER_AUTH_SECRET",
  "CF_EMAIL_API_TOKEN",
  "RESEND_API_KEY",
  "GOOGLE_CLIENT_SECRET",
];

/** The values of `envVars` that must be redacted from any output. */
export function secretValuesOf(envVars: ByocEnvVars): string[] {
  return SECRET_ENV_VAR_NAMES.flatMap((name) => {
    const value = envVars[name];
    return value === undefined ? [] : [value];
  });
}

/** A copy of `envVars` that is safe to print: secret values replaced, the rest kept. */
export function redactEnvVars(envVars: ByocEnvVars): Record<string, string> {
  const secret = new Set(SECRET_ENV_VAR_NAMES);
  return Object.fromEntries(
    Object.entries(envVars).map(([name, value]) => [name, secret.has(name) ? "[REDACTED]" : value]),
  );
}
