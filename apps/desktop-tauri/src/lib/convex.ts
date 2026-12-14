import { ConvexReactClient } from "convex/react";
import { defaultServerProfile } from "./auth-client";

/** Creates a Convex client bound to a specific server deployment URL. */
export function createConvexClientForServer(convexUrl: string): ConvexReactClient {
  return new ConvexReactClient(convexUrl);
}

/** The default Convex client for the configured server profile. */
export const convexClient = createConvexClientForServer(defaultServerProfile.convexUrl);
