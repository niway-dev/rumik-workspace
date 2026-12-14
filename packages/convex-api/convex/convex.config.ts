import betterAuth from "@convex-dev/better-auth/convex.config";
import presence from "@convex-dev/presence/convex.config.js";
import prosemirrorSync from "@convex-dev/prosemirror-sync/convex.config.js";
import { defineApp } from "convex/server";

const app = defineApp();
app.use(betterAuth);
// Layer 7.0 spike: both components stay behind `guarded*` wrappers (`docsCollab.ts`,
// `docsPresence.ts`); the client never reaches `components.*` directly.
app.use(prosemirrorSync);
app.use(presence);

export default app;
