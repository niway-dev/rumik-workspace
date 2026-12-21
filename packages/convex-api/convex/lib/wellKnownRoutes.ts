// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// declaration (the same pattern as `auth.ts`).
declare const process: { env: Record<string, string | undefined> };

import type { HttpRouter } from "convex/server";
import {
  sanitizeLogoUrl,
  type AuthMethod,
  type DeploymentIdentity,
  type DeploymentMode,
  type SignupPolicy,
} from "@rumik/domain/deployment";
import { httpAction } from "../_generated/server";
import { isGoogleOAuthEnabled } from "./authEnv";
import { isSignupInviteOnly } from "./signupGate";

export type PublicMetaRouteDef = {
  method: "GET" | "OPTIONS";
  path: string;
};

/**
 * The unauthenticated deployment metadata routes, beside Better Auth's, `AGENT_ROUTES`,
 * `GITHUB_ROUTES`, `FILE_ROUTES`, `DESKTOP_AUTH_ROUTES` and `OPS_ROUTES`. They read no database,
 * no session and no secret: only the public identity from environment variables, so
 * `tests/agentRoutes.test.ts` audits the table against `http.getRoutes()`.
 */
export const PUBLIC_META_ROUTES: readonly PublicMetaRouteDef[] = [
  { method: "GET", path: "/.well-known/rumik.json" },
  { method: "OPTIONS", path: "/.well-known/rumik.json" },
];

const MAX_NAME_LENGTH = 80;
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;

/** Trimmed, control-character-free, at most 80 chars; blank falls back by mode. */
function instanceName(raw: string | undefined, mode: DeploymentMode): string {
  const cleaned = (raw ?? "")
    .replace(CONTROL_CHARACTERS, "")
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  if (cleaned !== "") return cleaned;
  return mode === "cloud" ? "Rumik Cloud" : "Rumik";
}

/**
 * The normalized origin of a public deployment URL (https, or loopback http in dev, with no
 * credentials), or `undefined`. Reuses `sanitizeLogoUrl` for that protocol and credential rule.
 */
function publicOrigin(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  const normalized = sanitizeLogoUrl(value, value);
  return normalized === null ? undefined : new URL(normalized).origin;
}

function isStandardConvexSiteHost(hostname: string | undefined): boolean {
  return (
    hostname !== undefined && (hostname === "convex.site" || hostname.endsWith(".convex.site"))
  );
}

/**
 * Pure. The public deployment identity derived from environment variables. No I/O, no database,
 * no secrets and no PII; callers pass `process.env` or a test object.
 */
export function buildDeploymentIdentity(
  env: Record<string, string | undefined>,
): DeploymentIdentity {
  const mode: DeploymentMode = env.RUMIK_INSTANCE_MODE === "cloud" ? "cloud" : "self-hosted";
  const name = instanceName(env.RUMIK_INSTANCE_NAME, mode);
  const rawSiteOrigin = env.CONVEX_SITE_URL?.trim() ?? "";
  const siteOrigin = publicOrigin(rawSiteOrigin);
  const logoUrl = sanitizeLogoUrl(env.RUMIK_INSTANCE_LOGO_URL ?? "", rawSiteOrigin);
  const authMethods: readonly AuthMethod[] = isGoogleOAuthEnabled(env)
    ? ["password", "google"]
    : ["password"];
  const signup: SignupPolicy = isSignupInviteOnly(env) ? "invite-only" : "open";

  const candidateWebUrl = publicOrigin(env.RUMIK_WEB_URL?.trim() || env.SITE_URL?.trim());
  const webUrl = candidateWebUrl === siteOrigin ? undefined : candidateWebUrl;

  const candidateConvexUrl = publicOrigin(
    env.CONVEX_CLOUD_URL?.trim() || env.RUMIK_CONVEX_URL?.trim(),
  );
  const siteHost = siteOrigin === undefined ? undefined : new URL(siteOrigin).hostname;
  const convexUrl = isStandardConvexSiteHost(siteHost) ? undefined : candidateConvexUrl;

  return {
    name,
    logoUrl,
    mode,
    authMethods,
    signup,
    ...(webUrl === undefined ? {} : { webUrl }),
    ...(convexUrl === undefined ? {} : { convexUrl }),
  };
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

const GET_HEADERS = {
  ...CORS_HEADERS,
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=300",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/**
 * Registers one `PUBLIC_META_ROUTES` entry. `GET` answers the public identity document with
 * permissive CORS so browsers can discover the deployment before sign-in; `OPTIONS` answers the
 * preflight with 204. Only this handler reads `process.env`, and it touches neither the database
 * nor `ctx.auth`.
 */
export function publicMetaRoute(http: HttpRouter, def: PublicMetaRouteDef): void {
  http.route({
    path: def.path,
    method: def.method,
    handler: httpAction(async (_ctx, _request) => {
      if (def.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return new Response(JSON.stringify(buildDeploymentIdentity(process.env)), {
        status: 200,
        headers: GET_HEADERS,
      });
    }),
  });
}
