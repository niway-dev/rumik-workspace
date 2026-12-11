import { ConvexReactClient } from "convex/react";

/** The one Convex client: the auth provider authenticates it and the sync transport reads through it. */
export const convexClient = new ConvexReactClient(import.meta.env.VITE_CONVEX_URL);
