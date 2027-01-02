import type { AnyRouter } from "@tanstack/react-router";

import { errorData } from "@/lib/convex-errors";
import { RELAY_PATH } from "./paths";
import type { Properties, Sink } from "./sink";

// Error tracking and product events: docs/features/telemetry.md.
const MAX_WAITING = 100;
const MAX_ERRORS_PER_PAGE_LOAD = 50;

type TelemetryEvent = "sign_up_completed" | "workspace_created";

/** `null` while telemetry is off: no key, or on the server. */
let waiting: ((sink: Sink) => void)[] | null = null;
let sink: Sink | null = null;
let seen = new WeakSet<object>();
let errorCount = 0;
/** The template of the open page (`/w/$slug/...`), never its real address. */
let route = () => "/";

function send(action: (sink: Sink) => void) {
  if (sink !== null) action(sink);
  else if (waiting !== null && waiting.length < MAX_WAITING) waiting.push(action);
}

/** Global Privacy Control or Do Not Track: errors still go out, without who the person is. */
function asksForPrivacy(): boolean {
  const { doNotTrack, globalPrivacyControl } = navigator as Navigator & {
    globalPrivacyControl?: boolean;
  };
  return globalPrivacyControl === true || doNotTrack === "1";
}

const NOISE = /ResizeObserver loop|^Script error\.?$/;
const EXTENSION_FRAME = /(?:chrome|moz|safari-web)-extension:\/\//;

/** Whether an error is part of normal use, and not a fault to fix. */
function isExpected(error: unknown): boolean {
  if (errorData(error) !== null) return true;
  // A DOMException is not an Error in every browser.
  if ((error as { name?: unknown } | null)?.name === "AbortError") return true;
  if (!(error instanceof Error)) return false;
  if (NOISE.test(error.message)) return true;
  if (EXTENSION_FRAME.test(error.stack ?? "")) return true;
  return error instanceof TypeError && !navigator.onLine;
}

/** Convex hides the cause of a server failure and names the function and a request to look up. */
function convexDetails(error: unknown): Properties {
  const message = error instanceof Error ? error.message : "";
  const name = /\[CONVEX \w+\(([^)]+)\)\]/.exec(message)?.[1];
  if (name === undefined) return {};
  return {
    convex_function: name,
    convex_request_id: /\[Request ID: (\w+)\]/.exec(message)?.[1] ?? "unknown",
    $exception_fingerprint: `convex:${name}`,
  };
}

/** Reports a failure nobody expected. Safe to call anywhere: it does nothing while telemetry is off. */
export function reportError(error: unknown, properties: Properties & { source: string }) {
  if (sink === null && waiting === null) return;
  if (isExpected(error) || errorCount >= MAX_ERRORS_PER_PAGE_LOAD) return;
  if (typeof error === "object" && error !== null) {
    if (seen.has(error)) return;
    seen.add(error);
  }
  errorCount += 1;
  const details = { ...convexDetails(error), route: route(), ...properties };
  send((to) => to.error(error, details));
}

/** A failure the app recovered from: the same console warning, and a report a person can find. */
export function logWarning(message: string, detail?: unknown) {
  if (detail === undefined) console.warn(message);
  else console.warn(message, detail);
  const cause = detail instanceof Error ? detail : undefined;
  reportError(new Error(message, { cause }), { source: "warning", $exception_level: "warning" });
}

function sendEvent(name: TelemetryEvent | "$pageview") {
  if (asksForPrivacy()) return;
  const details = { route: route() };
  send((to) => to.event(name, details));
}

export function trackEvent(name: TelemetryEvent) {
  if (sink === null && waiting === null) return;
  sendEvent(name);
}

export function identifyMember(userId: string | null) {
  if (sink === null && waiting === null) return;
  if (!asksForPrivacy()) send((to) => to.member(userId));
}

type ConvexCalls = {
  mutation: (...args: never[]) => Promise<unknown>;
  action: (...args: never[]) => Promise<unknown>;
};

/** Reports the writes that fail on the server; the caller still gets the failure. */
function watchConvex(client: ConvexCalls) {
  for (const kind of ["mutation", "action"] as const) {
    const call = client[kind].bind(client);
    client[kind] = (...args: never[]) => {
      const result = call(...args);
      result.catch((error: unknown) => reportError(error, { source: `convex_${kind}` }));
      return result;
    };
  }
}

/** Starts telemetry in the browser. Without a key nothing is installed, loaded or sent. */
export function startTelemetry({
  router,
  convexClient,
  key,
  load = () => import("./sink"),
}: {
  router: Pick<AnyRouter, "state" | "subscribe">;
  convexClient: unknown;
  key: string | undefined;
  load?: () => Promise<typeof import("./sink")>;
}): void {
  if (!key || waiting !== null || sink !== null) return;
  waiting = [];
  route = () => String(router.state.matches.at(-1)?.fullPath ?? "/");

  window.addEventListener("error", (event) => {
    if (event.error) reportError(event.error, { source: "window" });
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportError(event.reason, { source: "promise" });
  });
  watchConvex(convexClient as ConvexCalls);

  let last: string | null = null;
  const countPage = () => {
    const current = router.state.location.pathname;
    if (current === last) return;
    last = current;
    sendEvent("$pageview");
  };
  router.subscribe("onResolved", countPage);

  const open = async () => {
    // The router announces no navigation for a page that came rendered from the server.
    countPage();
    try {
      const { openSink } = await load();
      sink = openSink({ key, host: `${window.location.origin}${RELAY_PATH}`, route });
      for (const action of waiting ?? []) action(sink);
    } catch {
      // Blocked or offline: the app works the same without it.
    }
    waiting = null;
  };
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => void open());
  else setTimeout(() => void open(), 1_000);
}

/** Tests only: one module instance serves every test of a file. */
export function resetTelemetryForTests() {
  waiting = null;
  sink = null;
  seen = new WeakSet();
  errorCount = 0;
  route = () => "/";
}
