import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import type { AuditAction, AuditActor, AuditOutcome, AuditTarget } from "@rumik/domain/audit";
import { addressKey } from "./authRateLimit";
import { visitorAddress } from "./visitorAddress";

type OperatorAccountAction = "account.exported" | "account.deletion_requested" | "account.deleted";
export type AccountAuditAction = Exclude<
  Extract<AuditAction, `account.${string}`>,
  OperatorAccountAction
>;
export type AccountAuditEvent = {
  action: AccountAuditAction;
  actor: AuditActor;
  target: AuditTarget;
  outcome: AuditOutcome;
  rateLimitKey?: string;
};
type RecordAccountEvent = (event: AccountAuditEvent) => Promise<unknown>;

type FoundUser = { user: { id: string } };
type ResetVerification = { value: string; expiresAt: Date | string | number };
type TwoFactorEvent = { action: AccountAuditAction; outcome: AuditOutcome; userId: string };

const VERIFY_CODE_PATHS = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];
const BACKUP_CODE_PATH = "/two-factor/verify-backup-code";
const DISABLE_PATH = "/two-factor/disable";
const REGENERATE_PATH = "/two-factor/generate-backup-codes";

const FAILED_CODE_OUTCOMES: Record<string, AuditOutcome> = {
  INVALID_CODE: "failure",
  INVALID_BACKUP_CODE: "failure",
  ACCOUNT_TEMPORARILY_LOCKED: "denied",
};

type AuthHookCtx = {
  path?: string;
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Headers;
  getSignedCookie?(name: string, secret: string): Promise<string | null | false | undefined>;
  context: {
    secret?: string;
    createAuthCookie?(name: string): { name: string };
    session?: { user?: { id?: string; twoFactorEnabled?: boolean | null } } | null;
    returned?: unknown;
    responseHeaders?: Headers;
    newSession?: { user?: { id?: string } } | null;
    internalAdapter?: {
      findUserByEmail(email: string): Promise<FoundUser | null>;
      findVerificationValue(identifier: string): Promise<ResetVerification | null>;
    };
  };
};

function userSessionId(ctx: AuthHookCtx): string | null {
  const id = ctx.context.newSession?.user?.id;
  return typeof id === "string" && id !== "" ? id : null;
}

function stringField(ctx: AuthHookCtx, name: string): string | null {
  const body = ctx.body?.[name];
  if (typeof body === "string") return body;
  const query = ctx.query?.[name];
  return typeof query === "string" ? query : null;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (part === undefined || part === "") return null;
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  try {
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function expiresAtMs(value: ResetVerification["expiresAt"]): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(value);
}

function redirectLocation(ctx: AuthHookCtx): string | null {
  const fromContext = ctx.context.responseHeaders?.get("location");
  if (typeof fromContext === "string" && fromContext !== "") return fromContext;
  const returned = ctx.context.returned;
  if (isAPIError(returned)) {
    const headers = returned.headers;
    if (headers instanceof Headers) {
      const location = headers.get("location");
      if (location !== null && location !== "") return location;
    }
  }
  return null;
}

function hasErrorParam(location: string): boolean {
  try {
    return new URL(location, "https://local.invalid").searchParams.has("error");
  } catch {
    return false;
  }
}

function isReadableLocation(location: string | null): location is string {
  if (location === null || location === "") return false;
  try {
    new URL(location, "https://local.invalid");
    return true;
  } catch {
    return false;
  }
}

function callbackFailed(ctx: AuthHookCtx): boolean {
  const returned = ctx.context.returned;
  if (!isAPIError(returned)) return false;
  if (returned.statusCode === 302) {
    const location = redirectLocation(ctx);
    return isReadableLocation(location) && hasErrorParam(location);
  }
  return returned.statusCode >= 400;
}

function isStatusTrueResponse(returned: unknown): boolean {
  return (
    typeof returned === "object" &&
    returned !== null &&
    (returned as { status?: unknown }).status === true
  );
}

function verifyEmailSucceeded(ctx: AuthHookCtx): boolean {
  const returned = ctx.context.returned;
  if (isAPIError(returned)) {
    if (returned.statusCode !== 302) return false;
    const location = redirectLocation(ctx);
    return isReadableLocation(location) && !hasErrorParam(location);
  }
  return isStatusTrueResponse(returned);
}

async function userIdForEmail(
  ctx: AuthHookCtx,
  email: string | null,
  fallback: string,
): Promise<string> {
  if (email === null) return fallback;
  const found = await ctx.context.internalAdapter
    ?.findUserByEmail(email.trim().toLowerCase())
    .catch(() => null);
  return found?.user.id ?? fallback;
}

async function pendingSignInUserId(ctx: AuthHookCtx): Promise<string | null> {
  const name = ctx.context.createAuthCookie?.("two_factor").name;
  const secret = ctx.context.secret;
  if (name === undefined || secret === undefined) return null;
  const identifier = await ctx.getSignedCookie?.(name, secret);
  if (typeof identifier !== "string" || identifier === "") return null;
  const pending = await ctx.context.internalAdapter?.findVerificationValue(identifier);
  return pending?.value ?? null;
}

async function twoFactorEvents(ctx: AuthHookCtx, path: string): Promise<TwoFactorEvent[]> {
  const returned = ctx.context.returned;
  const signedInId = ctx.context.session?.user?.id ?? null;
  const newSessionId = userSessionId(ctx);

  if (VERIFY_CODE_PATHS.includes(path)) {
    if (isAPIError(returned)) {
      const outcome = FAILED_CODE_OUTCOMES[String(returned.body?.code)];
      if (outcome === undefined) return [];
      const userId = signedInId ?? (await pendingSignInUserId(ctx)) ?? "unknown";
      return [{ action: "account.two_factor_failed", outcome, userId }];
    }
    const userId = newSessionId ?? signedInId;
    if (userId === null) return [];
    const events: TwoFactorEvent[] = [];
    if (path === BACKUP_CODE_PATH) {
      events.push({ action: "account.recovery_code_used", outcome: "success", userId });
    }
    // A refreshed session is not an enrolment: docs/features/security-log.md.
    if (newSessionId !== null && ctx.context.session?.user?.twoFactorEnabled !== true) {
      const action = signedInId === null ? "account.signed_in" : "account.two_factor_enabled";
      events.push({ action, outcome: "success", userId });
    }
    return events;
  }

  const userId = newSessionId ?? signedInId;
  if (userId === null || isAPIError(returned)) return [];
  const action =
    path === DISABLE_PATH ? "account.two_factor_disabled" : "account.recovery_codes_regenerated";
  return [{ action, outcome: "success", userId }];
}

// See docs/features/security-log.md.
export function securityLogPlugin(record: RecordAccountEvent): BetterAuthPlugin {
  const pendingResets = new Map<string, string>();

  return {
    id: "security-log",
    hooks: {
      before: [
        {
          matcher: (context: { path?: string }) => context.path === "/reset-password",
          handler: createAuthMiddleware(async (ctx) => {
            try {
              const hook = ctx as unknown as AuthHookCtx;
              const token = stringField(hook, "token");
              if (token === null) return;
              const verification = await hook.context.internalAdapter?.findVerificationValue(
                `reset-password:${token}`,
              );
              if (
                verification !== null &&
                verification !== undefined &&
                expiresAtMs(verification.expiresAt) >= Date.now()
              ) {
                pendingResets.set(token, verification.value);
              }
            } catch {
              return;
            }
          }),
        },
      ],
      after: [
        {
          matcher: (context: { path?: string }) =>
            context.path === "/sign-in/email" ||
            context.path === "/callback/:id" ||
            context.path === "/request-password-reset" ||
            context.path === "/reset-password" ||
            context.path === "/verify-email" ||
            context.path === DISABLE_PATH ||
            context.path === REGENERATE_PATH ||
            VERIFY_CODE_PATHS.includes(context.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            try {
              const hook = ctx as unknown as AuthHookCtx;
              const path = hook.path ?? "";

              if (path.startsWith("/two-factor/")) {
                for (const { action, outcome, userId } of await twoFactorEvents(hook, path)) {
                  await record({
                    action,
                    actor: { kind: "user", id: userId },
                    target: { kind: "account", id: userId },
                    outcome,
                  });
                }
                return;
              }

              if (path === "/sign-in/email") {
                const sessionId = userSessionId(hook);
                if (sessionId !== null) {
                  await record({
                    action: "account.signed_in",
                    actor: { kind: "user", id: sessionId },
                    target: { kind: "account", id: sessionId },
                    outcome: "success",
                  });
                  return;
                }
                const returned = hook.context.returned;
                if (!isAPIError(returned)) return;
                const userId = await userIdForEmail(hook, stringField(hook, "email"), "unknown");
                await record({
                  action: "account.sign_in_failed",
                  actor: { kind: "user", id: userId },
                  target: { kind: "account", id: userId },
                  outcome: returned.statusCode === 403 ? "denied" : "failure",
                });
                return;
              }

              if (path === "/callback/:id") {
                const sessionId = userSessionId(hook);
                if (sessionId !== null) {
                  await record({
                    action: "account.signed_in",
                    actor: { kind: "user", id: sessionId },
                    target: { kind: "account", id: sessionId },
                    outcome: "success",
                  });
                  return;
                }
                if (!callbackFailed(hook)) return;
                const rateLimitKey = await addressKey(
                  await visitorAddress(hook.headers ?? new Headers()),
                );
                await record({
                  action: "account.sign_in_failed",
                  actor: { kind: "user", id: "unknown" },
                  target: { kind: "account", id: "unknown" },
                  outcome: "failure",
                  rateLimitKey,
                });
                return;
              }

              if (path === "/request-password-reset") {
                if (isAPIError(hook.context.returned)) return;
                const userId = await userIdForEmail(hook, stringField(hook, "email"), "unknown");
                await record({
                  action: "account.password_reset_requested",
                  actor: { kind: "user", id: userId },
                  target: { kind: "account", id: userId },
                  outcome: "success",
                });
                return;
              }

              if (path === "/reset-password") {
                const token = stringField(hook, "token");
                if (
                  isAPIError(hook.context.returned) ||
                  !isStatusTrueResponse(hook.context.returned)
                ) {
                  if (token !== null) pendingResets.delete(token);
                  return;
                }
                const userId = token === null ? undefined : pendingResets.get(token);
                if (token !== null) pendingResets.delete(token);
                if (userId === undefined) return;
                await record({
                  action: "account.password_reset_completed",
                  actor: { kind: "user", id: userId },
                  target: { kind: "account", id: userId },
                  outcome: "success",
                });
                return;
              }

              if (path === "/verify-email") {
                if (!verifyEmailSucceeded(hook)) return;
                const token = typeof hook.query?.token === "string" ? hook.query.token : null;
                const payload = token === null ? null : decodeJwtPayload(token);
                const rawUserId = payload?.userId;
                const email = typeof payload?.email === "string" ? payload.email : null;
                let userId =
                  typeof rawUserId === "string" && rawUserId !== "" ? rawUserId : "unknown";
                if (userId === "unknown") userId = await userIdForEmail(hook, email, "unknown");
                await record({
                  action: "account.email_verified",
                  actor: { kind: "user", id: userId },
                  target: { kind: "account", id: userId },
                  outcome: "success",
                });
              }
            } catch {
              console.error("[security-log] failed to record an account event");
            }
          }),
        },
      ],
    },
  };
}
