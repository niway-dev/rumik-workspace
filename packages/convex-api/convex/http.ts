import { httpRouter } from "convex/server";
import { registerAdminKitRoutes } from "./lib/adminKitRoutes";
import { AGENT_ROUTES, agentRoute } from "./lib/agentRoutes";
import { GITHUB_ROUTES, githubRoute } from "./lib/githubRoutes";
import { DESKTOP_AUTH_ROUTES, desktopAuthRoute } from "./lib/desktopRoutes";
import { FILE_ROUTES, fileRoute } from "./lib/fileRoutes";
import { OPS_ROUTES, opsRoute } from "./lib/opsRoutes";
import { PUBLIC_META_ROUTES, publicMetaRoute } from "./lib/wellKnownRoutes";
import { registerAuthRateLimits } from "./lib/authRateLimit";
import { authComponent, createAuth, pendingTwoStepUserId, signedInUserId } from "./auth";

const http = httpRouter();

// `cors: true` allows the auth config's `trustedOrigins` (the web app and the desktop origins) and
// the `Better-Auth-Cookie` header the desktop's cross-domain client sends.
authComponent.registerRoutes(http, createAuth, { cors: true });

// The same Better Auth routes are reachable on `<deployment>.convex.site` without the web app's
// edge in front, so the ones a script can abuse (sign-up, the two email senders, email sign-in)
// take a per-address token first. Persisted in Convex, so every isolate sees the same count.
// `createAuth` only reads its context once a request runs, as `registerRoutes` itself relies on.
const staticTrustedOrigins = createAuth({} as Parameters<typeof createAuth>[0]).options
  .trustedOrigins;
registerAuthRateLimits(
  http,
  Array.isArray(staticTrustedOrigins) ? staticTrustedOrigins : [],
  signedInUserId,
  pendingTwoStepUserId,
);

// The agent API: `POST /agent/v1/<name>`, one entry per route in `AGENT_ROUTES`. No CORS, and no
// platform auth: the bearer is an `rmk_` key, resolved by the internal handler.
for (const route of AGENT_ROUTES) agentRoute(http, route);

// The GitHub integration: `POST /webhooks/github` (HMAC-authenticated) and the two setup callbacks
// (authenticated by a single-use state). No CORS, no platform auth.
for (const route of GITHUB_ROUTES) githubRoute(http, route);

// The signed file route: `GET /files/v1/<attachmentId>?exp=…&sig=…`. No CORS (an `<img>` needs
// none) and no platform auth: the HMAC signature is the credential, checked before any read.
for (const route of FILE_ROUTES) fileRoute(http, route);

// The desktop's sign-in bridge: `GET /auth/desktop/callback`. Better Auth issues the one-time token
// only to an https origin it trusts, so the browser returns here and the page hands off to the
// app. No CORS, no platform auth, no database read: it only relays the token to `rumik://`.
for (const route of DESKTOP_AUTH_ROUTES) desktopAuthRoute(http, route);

// Operator API: POST /ops/v1/<name> (docs/features/auth.md).
for (const route of OPS_ROUTES) opsRoute(http, route);

// Optional operator waitlist: GET and POST /api/admin-kit/* (docs/features/operator-waitlist.md).
registerAdminKitRoutes(http);

// Public deployment metadata for clients before sign-in (docs/features/auth.md).
for (const route of PUBLIC_META_ROUTES) publicMetaRoute(http, route);

export default http;
