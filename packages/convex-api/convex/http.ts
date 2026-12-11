import { httpRouter } from "convex/server";
import { authComponent, createAuth } from "./auth";

const http = httpRouter();

// `cors: true` allows the auth config's `trustedOrigins` (the web app and the desktop origins) and
// the `Better-Auth-Cookie` header the desktop's cross-domain client sends.
authComponent.registerRoutes(http, createAuth, { cors: true });

export default http;
