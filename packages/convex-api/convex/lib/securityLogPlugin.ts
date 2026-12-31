import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import type { AuditAction, AuditActor, AuditOutcome, AuditTarget } from "@rumik/domain/audit";

export type AccountAuditAction = Extract<AuditAction, `account.${string}`>;
export type AccountAuditEvent = {
  action: AccountAuditAction;
  actor: AuditActor;
  target: AuditTarget;
  outcome: AuditOutcome;
};
type RecordAccountEvent = (event: AccountAuditEvent) => Promise<unknown>;

type FoundUser = { user: { id: string } };
type ResetVerification = { value: string; expiresAt: Date | string | number };

type AuthHookCtx = {
  path?: string;
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  context: {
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

function stringBody(ctx: AuthHookCtx, name: string): string | null {
  const value = ctx.body?.[name];
  return typeof value === "string" ? value : null;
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
  if (fromContext !== null && fromContext !== undefined) return fromContext;
  const returned = ctx.context.returned;
  if (isAPIError(returned) && returned.headers instanceof Headers) {
    return returned.headers.get("location");
  }
  return null;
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
              const token = stringBody(hook, "token");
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
            context.path === "/verify-email",
          handler: createAuthMiddleware(async (ctx) => {
            try {
              const hook = ctx as unknown as AuthHookCtx;
              const path = hook.path ?? "";

              if (path === "/sign-in/email" || path === "/callback/:id") {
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
                if (path === "/callback/:id" && !isAPIError(hook.context.returned)) return;
                const email = path === "/sign-in/email" ? stringBody(hook, "email") : null;
                const userId = await userIdForEmail(hook, email, "unknown");
                const returned = hook.context.returned;
                const status = isAPIError(returned) ? returned.statusCode : undefined;
                await record({
                  action: "account.sign_in_failed",
                  actor: { kind: "user", id: userId },
                  target: { kind: "account", id: userId },
                  outcome: status === 403 ? "denied" : "failure",
                });
                return;
              }

              if (path === "/request-password-reset") {
                if (isAPIError(hook.context.returned)) return;
                const userId = await userIdForEmail(hook, stringBody(hook, "email"), "unknown");
                await record({
                  action: "account.password_reset_requested",
                  actor: { kind: "user", id: userId },
                  target: { kind: "account", id: userId },
                  outcome: "success",
                });
                return;
              }

              if (path === "/reset-password") {
                const token = stringBody(hook, "token");
                if (isAPIError(hook.context.returned)) {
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
                const returned = hook.context.returned;
                if (isAPIError(returned)) {
                  const location = redirectLocation(hook) ?? "";
                  const successRedirect =
                    returned.statusCode === 302 && !/[?&]error=/.test(location);
                  if (!successRedirect) return;
                }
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
