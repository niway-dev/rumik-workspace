import betterAuth from "@convex-dev/better-auth/convex.config";
import presence from "@convex-dev/presence/convex.config.js";
import prosemirrorSync from "@convex-dev/prosemirror-sync/convex.config.js";
import { defineApp } from "convex/server";
import adminKit from "niway-admin-kit-convex/convex.config";

const app = defineApp();
app.use(betterAuth);
// Layer 7.0 spike: both components stay behind `guarded*` wrappers (`docsCollab.ts`,
// `docsPresence.ts`); the client never reaches `components.*` directly.
app.use(prosemirrorSync);
app.use(presence);
// The optional operator waitlist (docs/features/operator-waitlist.md). Its `store` functions check no caller:
// reach them only through `lib/adminKitRoutes.ts`, never from a public function.
app.use(adminKit);

export default app;
