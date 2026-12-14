import { ConvexReactClient } from "convex/react";
import { defaultServerProfile } from "./auth-client";

/** Creates a Convex client bound to a specific server deployment URL. */
export function createConvexClientForServer(convexUrl: string): ConvexReactClient {
  return new ConvexReactClient(convexUrl);
}

let defaultClient: ConvexReactClient | undefined;

/**
 * The Convex client of the build's configured server, created on first use. Lazy so importing this
 * module opens no connection: the running app builds its clients per server in the runtime manager.
 */
export function getDefaultConvexClient(): ConvexReactClient {
  defaultClient ??= createConvexClientForServer(defaultServerProfile.convexUrl);
  return defaultClient;
}
