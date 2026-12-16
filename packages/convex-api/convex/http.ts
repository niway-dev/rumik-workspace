import { httpRouter } from "convex/server";
import { AGENT_ROUTES, agentRoute } from "./lib/agentRoutes";
import { GITHUB_ROUTES, githubRoute } from "./lib/githubRoutes";
import { FILE_ROUTES, fileRoute } from "./lib/fileRoutes";
import { authComponent, createAuth } from "./auth";

const http = httpRouter();

// `cors: true` allows the auth config's `trustedOrigins` (the web app and the desktop origins) and
// the `Better-Auth-Cookie` header the desktop's cross-domain client sends.
authComponent.registerRoutes(http, createAuth, { cors: true });

// The agent API: `POST /agent/v1/<name>`, one entry per route in `AGENT_ROUTES`. No CORS, and no
// platform auth: the bearer is an `rmk_` key, resolved by the internal handler.
for (const route of AGENT_ROUTES) agentRoute(http, route);

// The GitHub integration: `POST /webhooks/github` (HMAC-authenticated) and the two setup callbacks
// (authenticated by a single-use state). No CORS, no platform auth.
for (const route of GITHUB_ROUTES) githubRoute(http, route);

// The signed file route: `GET /files/v1/<attachmentId>?exp=…&sig=…`. No CORS (an `<img>` needs
// none) and no platform auth: the HMAC signature is the credential, checked before any read.
for (const route of FILE_ROUTES) fileRoute(http, route);

export default http;
