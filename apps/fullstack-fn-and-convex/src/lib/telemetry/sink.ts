import PostHog from "posthog-js-lite";

import { scrubDeep } from "./scrub";

// Loaded on its own, after the app, and named without "posthog" so an ad blocker does not stop it.
export type Properties = Record<string, string | number | boolean>;

export type Sink = {
  event: (name: string, properties?: Properties) => void;
  error: (error: unknown, properties: Properties) => void;
  member: (userId: string | null) => void;
};

/** `route` is the template of a page (`/w/$slug/...`), never its real address. */
export function openSink({
  key,
  host,
  route,
}: {
  key: string;
  host: string;
  route: () => string;
}): Sink {
  const client = new PostHog(key, {
    host,
    persistence: "memory",
    autocapture: false,
    captureHistoryEvents: false,
    preloadFeatureFlags: false,
    disableRemoteFeatureFlags: true,
    disableRemoteConfig: true,
    disableSurveys: true,
    disableGeoip: true,
    // The relay reads the body to check the key.
    disableCompression: true,
    personProfiles: "identified_only",
    before_send: (event) => {
      const properties = scrubDeep(event.properties ?? {}) as NonNullable<typeof event.properties>;
      delete properties.$referrer;
      // A report that waited for this file says which page it came from.
      const page = (event.properties?.route as string | undefined) ?? route();
      properties.$current_url = `${window.location.origin}${page}`;
      properties.$pathname = page;
      delete properties.route;
      return { ...event, properties };
    },
  });
  let member: string | null = null;
  return {
    event: (name, properties) => void client.capture(name, properties),
    error: (error, properties) => client.captureException(error, properties),
    member: (userId) => {
      if (userId === member) return;
      if (member !== null) client.reset();
      member = userId;
      if (userId !== null) client.identify(userId);
    },
  };
}
