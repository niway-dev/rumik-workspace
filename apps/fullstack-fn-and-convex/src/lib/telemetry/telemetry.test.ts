import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";

import {
  identifyMember,
  logWarning,
  reportError,
  resetTelemetryForTests,
  startTelemetry,
  trackEvent,
} from "./index";

// The real PostHog client against a fake network: what these tests read is what would be sent.
const KEY = "phc_test";
const MEMBER = "member-id-1";

type Sent = { api_key: string; batch: { event: string; properties: Record<string, unknown> }[] };

const fetchMock = vi.fn(
  async (_url: string, _init?: { body?: unknown }) => new Response("{}", { status: 200 }),
);

function fakeRouter() {
  const listeners: (() => void)[] = [];
  const router = {
    state: {
      matches: [{ fullPath: "/w/$slug/issues/$issueKey" }],
      location: { pathname: "/w/secret-workspace/issues/CORE-1" },
    },
    subscribe: (_event: string, listener: () => void) => {
      listeners.push(listener);
      return () => undefined;
    },
  };
  return { router: router as never, resolve: () => listeners.forEach((listener) => listener()) };
}

function start(options: { key?: string; convexClient?: object } = {}) {
  const { router, resolve } = fakeRouter();
  const convexClient = options.convexClient ?? {
    mutation: async () => undefined,
    action: async () => undefined,
  };
  startTelemetry({ router, convexClient, key: "key" in options ? options.key : KEY });
  return { resolve };
}

/** Everything sent so far, after the client hands its queue over as it does when a tab closes. */
async function sent(): Promise<Sent["batch"]> {
  await vi.waitFor(() => {
    window.dispatchEvent(new Event("pagehide"));
    expect(fetchMock).toHaveBeenCalled();
  });
  return fetchMock.mock.calls.flatMap(([, init]) => (JSON.parse(String(init?.body)) as Sent).batch);
}

beforeEach(() => {
  resetTelemetryForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("requestIdleCallback", (run: () => void) => setTimeout(run, 0));
  window.history.replaceState(null, "", "/w/secret-workspace/issues/CORE-1?token=secret-token");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("telemetry without a key", () => {
  it("installs, loads and sends nothing", async () => {
    const listen = vi.spyOn(window, "addEventListener");
    const load = vi.fn();
    const mutation = async () => undefined;
    const convexClient = { mutation, action: mutation };
    startTelemetry({ router: fakeRouter().router, convexClient, key: undefined, load });
    reportError(new Error("boom"), { source: "route" });
    trackEvent("workspace_created");
    identifyMember(MEMBER);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(listen).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(convexClient.mutation).toBe(mutation);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("telemetry with a key", () => {
  it("sends the error to our own origin without names, addresses, tokens or content", async () => {
    const { resolve } = start();
    resolve();
    identifyMember(MEMBER);
    reportError(
      new Error(
        'Bad node paragraph("secret content") at https://app.test/invite/secret-token for ann@example.com in /w/secret-workspace/docs',
      ),
      { source: "route" },
    );
    const batch = await sent();

    expect(fetchMock.mock.calls[0]![0]).toBe(`${window.location.origin}/relay/batch/`);
    const text = JSON.stringify(fetchMock.mock.calls.map(([, init]) => init?.body));
    for (const secret of ["secret", "ann@example.com", "CORE-1"])
      expect(text).not.toContain(secret);

    const names = batch.map((item) => item.event);
    expect(names).toEqual(expect.arrayContaining(["$pageview", "$identify", "$exception"]));
    const exception = batch.find((item) => item.event === "$exception")!;
    expect(exception.properties).toMatchObject({
      source: "route",
      $pathname: "/w/$slug/issues/$issueKey",
      $current_url: `${window.location.origin}/w/$slug/issues/$issueKey`,
    });
    expect(text).toContain("Bad node paragraph(");
  });

  it("counts the first page once, which the router does not announce after a server render", async () => {
    const { resolve } = start();
    await vi.waitFor(async () => expect(await sent()).not.toEqual([]));
    resolve();
    const batch = await sent();
    expect(batch.filter((item) => item.event === "$pageview")).toHaveLength(1);
  });

  it("reports a Convex write that fails on the server under its function, and still rejects", async () => {
    const failure = new Error(
      "[CONVEX M(issues:create)] [Request ID: abc123] Server Error\n  Called by client",
    );
    const convexClient = {
      mutation: async () => {
        throw failure;
      },
      action: async () => undefined,
    };
    start({ convexClient });
    await expect(convexClient.mutation()).rejects.toBe(failure);
    const [exception] = (await sent()).filter((item) => item.event === "$exception");

    expect(exception!.properties).toMatchObject({
      source: "convex_mutation",
      convex_function: "issues:create",
      convex_request_id: "abc123",
      $exception_fingerprint: "convex:issues:create",
    });
    expect(JSON.stringify(exception!.properties.$exception_list)).not.toContain("abc123");
  });

  it("leaves out refusals, aborted requests, browser noise and repeats", async () => {
    start();
    reportError(new ConvexError({ code: "PERMISSION", message: "No" }), { source: "query" });
    reportError(new DOMException("Stopped", "AbortError"), { source: "query" });
    reportError(new Error("ResizeObserver loop limit exceeded"), { source: "window" });
    const error = new Error("once");
    reportError(error, { source: "route" });
    reportError(error, { source: "window" });
    const batch = await sent();

    expect(batch.filter((item) => item.event === "$exception")).toHaveLength(1);
  });

  it("stops after 50 errors in one page load", async () => {
    start();
    for (let index = 0; index < 80; index += 1) {
      reportError(new Error(`loop ${index}`), { source: "window" });
    }
    expect((await sent()).filter((item) => item.event === "$exception")).toHaveLength(50);
  });

  it("keeps the console warning and reports it as a warning with its cause", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    start();
    const cause = new Error("disk full");
    logWarning("The local replica cannot open", cause);

    expect(warn).toHaveBeenCalledWith("The local replica cannot open", cause);
    const [exception] = (await sent()).filter((item) => item.event === "$exception");
    expect(exception!.properties.$exception_level).toBe("warning");
    expect(JSON.stringify(exception!.properties.$exception_list)).toContain("disk full");
  });

  it("sends only anonymous errors when the browser asks for privacy", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: true, doNotTrack: "1", userAgent: "test" });
    const { resolve } = start();
    resolve();
    identifyMember(MEMBER);
    trackEvent("workspace_created");
    reportError(new Error("boom"), { source: "route" });
    const batch = await sent();

    expect(batch.map((item) => item.event)).toEqual(["$exception"]);
    expect(JSON.stringify(batch)).not.toContain(MEMBER);
  });
});
