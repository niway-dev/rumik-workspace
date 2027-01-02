import { describe, expect, it, vi } from "vitest";
import { areaOf, createServerTelemetry } from "./server";

const KEY = "phc_test";
const relayRequest = (init: RequestInit = {}, path = "/relay/batch/") =>
  new Request(`https://app.example.test${path}`, {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ api_key: KEY, batch: [] }),
    ...init,
  });

/** A body of unknown length, as a script can send it. */
const streamOf = (chunks: number, pulled: () => void) =>
  new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled();
      if (chunks-- > 0) controller.enqueue(new Uint8Array(100_000));
      else controller.close();
    },
  });

function setup() {
  // Like the `fetch` of a Worker, it refuses to run as a method of another object.
  const send = vi.fn(async function (this: unknown, _url: unknown, _init?: RequestInit) {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    return new Response('{"status":1}');
  });
  return { send, telemetry: createServerTelemetry({ key: KEY, send: send as never }) };
}

describe("the relay", () => {
  it("passes a batch on without the cookies or the address of the person", async () => {
    const { send, telemetry } = setup();
    const response = await telemetry.relay(
      relayRequest({
        headers: {
          cookie: "session=secret",
          "cf-connecting-ip": "203.0.113.7",
          "sec-fetch-site": "same-origin",
        },
      }),
    );

    expect(response?.status).toBe(200);
    expect(send).toHaveBeenCalledWith("https://us.i.posthog.com/batch/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: KEY, batch: [] }),
    });
  });

  it.each([
    ["another path", relayRequest({}, "/relay/flags/"), 404],
    ["another method", new Request("https://app.example.test/relay/batch/"), 405],
    ["another site", relayRequest({ headers: { "sec-fetch-site": "cross-site" } }), 403],
    ["a caller that is not a browser", relayRequest({ headers: {} }), 403],
    [
      "another origin in an old browser",
      relayRequest({ headers: { origin: "https://evil.test" } }),
      403,
    ],
    ["another key", relayRequest({ body: '{"api_key":"phc_other"}' }), 403],
    ["a body that is not JSON", relayRequest({ body: "nope" }), 400],
    ["a body that is too large", relayRequest({ body: "x".repeat(1_000_001) }), 413],
  ])("refuses %s", async (_name, request, status) => {
    const { send, telemetry } = setup();
    expect((await telemetry.relay(request))?.status).toBe(status);
    expect(send).not.toHaveBeenCalled();
  });

  it("accepts an old browser that names only its origin", async () => {
    const { telemetry } = setup();
    const request = relayRequest({ headers: { origin: "https://app.example.test" } });
    expect((await telemetry.relay(request))?.status).toBe(200);
  });

  it("stops reading a body without a length once it passes the limit", async () => {
    const { send, telemetry } = setup();
    const pulled = vi.fn();
    const body = streamOf(1_000, pulled);
    const request = relayRequest({ body, duplex: "half" } as RequestInit);
    expect((await telemetry.relay(request))?.status).toBe(413);
    expect(pulled.mock.calls.length).toBeLessThan(20);
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves every other address to the app, and answers 502 when PostHog is down", async () => {
    const { send, telemetry } = setup();
    expect(await telemetry.relay(relayRequest({}, "/relayed"))).toBeNull();
    send.mockRejectedValueOnce(new Error("down"));
    expect((await telemetry.relay(relayRequest()))?.status).toBe(502);
  });
});

describe("a failure of the Worker", () => {
  const details = { area: "/w", method: "GET", status: 500, durationMs: 12 };

  it("sends the error and a log line, without content", async () => {
    const { send, telemetry } = setup();
    await telemetry.failure(details, new Error('Bad value "secret content" for ann@example.com'));

    const urls = send.mock.calls.map(([url]) => String(url));
    expect(urls.every((url) => url.startsWith("https://us.i.posthog.com/"))).toBe(true);
    expect(urls.some((url) => url.includes("logs"))).toBe(true);
    const bodies = await Promise.all(
      send.mock.calls.map(([, init]) => new Response(init?.body as BodyInit).text()),
    );
    expect(bodies.join()).toContain("$exception");
    expect(bodies.join()).toContain("Bad value");
    expect(bodies.join()).not.toContain("secret content");
    expect(bodies.join()).not.toContain("ann@example.com");
  });

  it("never throws", async () => {
    const telemetry = createServerTelemetry({
      key: KEY,
      send: (() => Promise.reject(new Error("down"))) as never,
    });
    await expect(telemetry.failure(details)).resolves.toBeUndefined();
  }, 30_000);
});

describe("areaOf", () => {
  it.each([
    ["/w/secret/issues", "/w"],
    ["/invite/secret-token", "/invite"],
    ["/api/auth/sign-up/email", "/api/auth/sign-up"],
    ["/", "/"],
  ])("names %s as %s", (path, area) => expect(areaOf(path)).toBe(area));
});
