import type { HttpRouter } from "convex/server";
import { httpAction } from "../_generated/server";
import { DESKTOP_CALLBACK_PATH } from "./desktopOrigins";

export type DesktopAuthRouteDef = {
  method: "GET";
  path: string;
};

/**
 * The desktop's sign-in bridge, beside Better Auth's routes and `AGENT_ROUTES`. It carries no
 * credential of its own and reads no database: it only relays a one-time token that Better Auth
 * already issued (single use, 3 minutes) to the app, behind the app's own `state` nonce.
 * `tests/agentRoutes.test.ts` accepts exactly this table.
 */
export const DESKTOP_AUTH_ROUTES: readonly DesktopAuthRouteDef[] = [
  { method: "GET", path: DESKTOP_CALLBACK_PATH },
];

/**
 * The only place the bridge ever sends the browser. A fixed scheme, host and path: nothing of the
 * request URL can change where it points, so the page is not an open redirect.
 */
const APP_CALLBACK = "rumik://auth/callback";

// The same rules the desktop parser applies (`apps/desktop-tauri/src/lib/deep-link.ts`,
// `server-profile.ts` and `oauth-errors.ts`), copied because a Convex module cannot import an app.
// Every accepted value is URL-safe as it is, so none needs percent-encoding.
const PROFILE_PATTERN = /^[a-z0-9._-]{1,128}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{1,512}$/;
const ERROR_CODE_PATTERN = /^[a-z0-9_]{1,64}$/i;

function single(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 ? values[0]! : null;
}

/**
 * The `rumik://auth/callback` link for a bridge request, or `null` when the request is not exactly
 * what the desktop asked for: one valid `profile`, one valid `state`, and either one valid `ott`
 * or one valid `error`, never both. Extra parameters (Better Auth may add some) are ignored and
 * never copied.
 */
export function buildDesktopCallbackLink(params: URLSearchParams): string | null {
  const profile = single(params, "profile");
  const state = single(params, "state");
  const ott = single(params, "ott");
  const error = single(params, "error");
  if (profile === null || state === null) return null;
  if (!PROFILE_PATTERN.test(profile) || profile === "." || profile === "..") return null;
  if (!TOKEN_PATTERN.test(state)) return null;
  if (params.has("ott") === params.has("error")) return null; // exactly one of the two
  if (ott !== null) {
    if (!TOKEN_PATTERN.test(ott)) return null;
    return `${APP_CALLBACK}?profile=${profile}&state=${state}&ott=${ott}`;
  }
  if (error === null || !ERROR_CODE_PATTERN.test(error)) return null;
  return `${APP_CALLBACK}?profile=${profile}&state=${state}&error=${error}`;
}

/** The app's one-shot listener asks for an unprivileged port; the OS hands out such ports. */
const PORT_PATTERN = /^[1-9][0-9]{3,4}$/;

/**
 * Where the page sends the browser: `link` (always the `rumik://auth/callback` link, also the one
 * offered to copy) and `target`, which is `link` itself, or the app's loopback listener
 * `http://127.0.0.1:<port>/callback?…` when the desktop named one with `port` (RFC 8252 §7.3).
 * The loopback host and path are fixed and only the validated port varies, so the page is still
 * not an open redirect. `null` when the request is not valid, including a malformed `port`.
 */
export function buildDesktopReturn(
  params: URLSearchParams,
): { link: string; target: string } | null {
  const link = buildDesktopCallbackLink(params);
  if (link === null) return null;
  if (!params.has("port")) return { link, target: link };
  const port = single(params, "port");
  if (port === null || !PORT_PATTERN.test(port)) return null;
  const value = Number(port);
  if (value < 1024 || value > 65535) return null;
  const query = link.slice(APP_CALLBACK.length); // `?profile=…&state=…&ott=…` (or `&error=…`)
  return { link, target: `http://127.0.0.1:${value}/callback${query}` };
}

function nonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const PAGE_STYLE =
  "body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;text-align:center;color:#1a1a1a;background:#fafafa}main{padding:24px;max-width:560px}a{color:#2b59ff}.fallback{margin-top:32px;font-size:14px;color:#555}.row{display:flex;gap:8px}input{flex:1;min-width:0;font:13px ui-monospace,monospace;padding:6px 8px;border:1px solid #ccc;border-radius:6px;background:#fff}button{font:inherit;padding:6px 12px;border:1px solid #ccc;border-radius:6px;background:#fff;cursor:pointer}";

const SECURITY_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

/**
 * The page that hands off to the app. `link` and `target` come from `buildDesktopReturn`, so they
 * hold only URL-safe characters; their `&` separators are escaped for the HTML attributes. The
 * page navigates to `target` (the app's loopback listener, or `link`) and offers `link` to copy.
 *
 * It also shows the link with a Copy button: when no installed app owns `rumik://` (a `tauri dev`
 * build on macOS, where the OS routes custom schemes only to bundled apps), the browser drops the
 * redirect without a word, and the member pastes the link into the sign-in screen instead. The
 * link was already in this page's HTML (the anchor), and its token is single use and expires in
 * 3 minutes; the app still checks its `state` nonce.
 */
export function handoffPage(link: string, target: string = link): Response {
  const n = nonce();
  const attr = link.replaceAll("&", "&amp;");
  const targetAttr = target.replaceAll("&", "&amp;");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Opening Rumik…</title><style nonce="${n}">${PAGE_STYLE}</style></head>
<body><main><h1>Opening Rumik…</h1><p>You can close this tab.</p><p><a id="open" href="${targetAttr}">Open Rumik</a></p>
<section class="fallback"><p>Rumik did not open? Copy this link and paste it on the Rumik sign-in screen.</p>
<div class="row"><input id="link" readonly aria-label="Sign-in link" value="${attr}"><button id="copy" type="button">Copy</button></div></section></main>
<script nonce="${n}">history.replaceState(null,"",location.pathname);var f=document.getElementById("link"),b=document.getElementById("copy");f.addEventListener("focus",function(){f.select()});b.addEventListener("click",function(){f.select();(navigator.clipboard?navigator.clipboard.writeText(f.value):Promise.reject()).then(function(){b.textContent="Copied"},function(){document.execCommand("copy");b.textContent="Copied"})});location.replace(${JSON.stringify(target)});</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${n}'; style-src 'nonce-${n}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

/** A request that is not a desktop sign-in return: a plain page, no redirect, nothing echoed. */
export function invalidLinkPage(): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Sign-in link not valid</title></head>
<body><h1>This sign-in link is not valid</h1><p>Go back to Rumik and start the sign-in again.</p></body></html>`;
  return new Response(html, {
    status: 400,
    headers: { ...SECURITY_HEADERS, "Content-Security-Policy": "default-src 'none'" },
  });
}

/**
 * `GET /auth/desktop/callback?profile=<id>&state=<nonce>&ott=<token>` (or `&error=<code>`), with
 * an optional `&port=<n>` naming the app's loopback listener.
 *
 * Why this exists: Better Auth's cross-domain plugin issues the one-time token only when the
 * redirect target is an exact `http(s)` entry of `trustedOrigins`, never a custom scheme. The
 * desktop therefore names this route (this deployment's own, trusted origin) as `callbackURL`, and
 * the page relays the token to the app: to its loopback listener when `port` is given, otherwise
 * over `rumik://auth/callback`. The app checks its `state` nonce before it exchanges the token.
 */
export function desktopAuthRoute(http: HttpRouter, def: DesktopAuthRouteDef): void {
  http.route({
    path: def.path,
    method: def.method,
    handler: httpAction(async (_ctx, request) => {
      const result = buildDesktopReturn(new URL(request.url).searchParams);
      return result === null ? invalidLinkPage() : handoffPage(result.link, result.target);
    }),
  });
}
