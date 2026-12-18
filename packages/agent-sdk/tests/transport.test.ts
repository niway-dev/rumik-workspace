import { describe, expect, it } from "vitest";
import { RumikApiError, exitCodeFor } from "../src/errors";
import { Transport, normalizeBaseUrl, parseRetryAfter } from "../src/transport";
import { BASE, KEY, caught, fail, fakeFetch, noSleep, ok } from "./helpers";

function transport(
  handler: Parameters<typeof fakeFetch>[0],
  extra: Partial<ConstructorParameters<typeof Transport>[0]> = {},
) {
  const f = fakeFetch(handler);
  const s = noSleep();
  return {
    ...f,
    ...s,
    transport: new Transport({
      baseUrl: BASE,
      apiKey: KEY,
      fetch: f.fetch,
      sleep: s.sleep,
      random: () => 0.5,
      ...extra,
    }),
  };
}

describe("request shape", () => {
  it("POSTs JSON to /agent/v1/<name> with the bearer key and Rumik-Client", async () => {
    const t = transport(() => ok({ hello: 1 }));
    expect(await t.transport.call("agent.whoami", { includeContext: true })).toEqual({ hello: 1 });
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({
      url: `${BASE}/agent/v1/agent.whoami`,
      headers: {
        authorization: `Bearer ${KEY}`,
        "content-type": "application/json",
        "rumik-client": "cli",
      },
      body: { includeContext: true },
    });
  });

  it("sends Rumik-Client: mcp when asked and never puts the key in the URL or the body", async () => {
    const t = transport(() => ok({}), { client: "mcp" });
    await t.transport.call("agent.catalog");
    expect(t.calls[0]!.headers["rumik-client"]).toBe("mcp");
    expect(t.calls[0]!.url).not.toContain(KEY);
    expect(JSON.stringify(t.calls[0]!.body)).not.toContain(KEY);
  });

  it("normalizes the base URL and refuses plain http outside localhost", () => {
    expect(normalizeBaseUrl("https://x.convex.site/")).toBe("https://x.convex.site");
    expect(normalizeBaseUrl("http://localhost:3211")).toBe("http://localhost:3211");
    expect(normalizeBaseUrl("http://127.0.0.1:3211/")).toBe("http://127.0.0.1:3211");
    for (const bad of [
      "http://x.convex.site",
      "not a url",
      "https://u:p@x.site",
      "https://x.site/?k=1",
    ]) {
      expect(() => normalizeBaseUrl(bad), bad).toThrow(RumikApiError);
    }
  });

  it("refuses a key that is not rmk_ plus 43 characters", () => {
    expect(() => new Transport({ baseUrl: BASE, apiKey: "rmk_short" })).toThrow(/rmk_/);
    expect(() => new Transport({ baseUrl: BASE, apiKey: "x".repeat(47) })).toThrow(RumikApiError);
  });
});

describe("errors", () => {
  it("maps code, status, field, reason, currentRev and opSeq", async () => {
    const t = transport(() =>
      fail(409, "CONFLICT", "stale", { reason: "stale", currentRev: 7, opSeq: 3, field: "body" }),
    );
    const error = await caught(t.transport.call("issues.update", { operationId: "x" }));
    expect(error).toBeInstanceOf(RumikApiError);
    expect(error).toMatchObject({
      code: "CONFLICT",
      status: 409,
      origin: "server",
      field: "body",
      reason: "stale",
      currentRev: 7,
      opSeq: 3,
    });
    expect(t.calls).toHaveLength(1);
    expect(exitCodeFor(error)).toBe(4);
    expect(error.toJSON()).toEqual({
      code: "CONFLICT",
      message: "stale",
      status: 409,
      field: "body",
      reason: "stale",
      currentRev: 7,
      opSeq: 3,
    });
  });

  it("flags a merge conflict", async () => {
    const t = transport(() => fail(409, "CONFLICT", "overlap", { reason: "MERGE_CONFLICT" }));
    const error = await caught(t.transport.call("docs.update"));
    expect(error.isMergeConflict).toBe(true);
  });

  it.each([
    [400, "VALIDATION", 2],
    [401, "UNAUTHENTICATED", 3],
    [403, "FORBIDDEN", 3],
    [403, "QUOTA_EXCEEDED", 3],
    [404, "NOT_FOUND", 1],
    [500, "INTERNAL", 1],
  ])("does not retry %i %s and maps it to exit code %i", async (status, code, exit) => {
    const t = transport(() => fail(status, code));
    const error = await caught(t.transport.call("issues.get", { key: "RMK-1" }));
    expect(error).toMatchObject({ code, status });
    expect(t.calls).toHaveLength(1);
    expect(exitCodeFor(error)).toBe(exit);
  });

  it("turns an unknown code into INTERNAL and a non-JSON error body into a typed error", async () => {
    const unknown = transport(() => fail(418, "TEAPOT"));
    expect(await unknown.transport.call("agent.catalog").catch((e) => e)).toMatchObject({
      code: "INTERNAL",
      status: 418,
    });
    const html = transport(() => new Response("<html>bad gateway</html>", { status: 500 }));
    expect(await html.transport.call("agent.catalog").catch((e) => e)).toMatchObject({
      code: "INTERNAL",
      status: 500,
    });
  });

  it("does not retry a 200 that is not the API's JSON", async () => {
    const t = transport(() => new Response("oops", { status: 200 }));
    const error = await caught(t.transport.call("agent.catalog"));
    expect(error).toMatchObject({ code: "NETWORK", status: 200 });
    expect(t.calls).toHaveLength(1);
  });
});

describe("retries", () => {
  it("waits Retry-After on a 429 and replays the same body (same operationId)", async () => {
    const t = transport((_call, index) =>
      index < 2
        ? fail(429, "RATE_LIMITED", "slow down", undefined, { "retry-after": "2" })
        : ok({ commentId: "c1" }),
    );
    const body = { key: "RMK-1", operationId: "0190-op", body: "hi" };
    expect(await t.transport.call("comments.create", body)).toEqual({ commentId: "c1" });
    expect(t.waits).toEqual([2000, 2000]);
    expect(t.calls).toHaveLength(3);
    expect(t.calls.map((c) => c.body)).toEqual([body, body, body]);
  });

  it("backs off exponentially with jitter on 503 and on network errors", async () => {
    let n = 0;
    const t = transport(() => {
      n++;
      if (n === 1) throw new TypeError("fetch failed");
      if (n === 2) return fail(503, "INTERNAL");
      return ok({ ok: true });
    });
    expect(await t.transport.call("agent.catalog")).toEqual({ ok: true });
    // base 500, doubled; random 0.5 gives 0.75 of each step.
    expect(t.waits).toEqual([375, 750]);
  });

  it("gives up after maxRetries and surfaces the last error with retryAfterMs", async () => {
    const t = transport(
      () => fail(429, "RATE_LIMITED", "slow", { reason: "quota" }, { "retry-after": "1" }),
      { retry: { maxRetries: 2 } },
    );
    const error = await caught(t.transport.call("comments.create", { operationId: "x" }));
    expect(error).toMatchObject({
      code: "RATE_LIMITED",
      status: 429,
      retryAfterMs: 1000,
      reason: "quota",
    });
    expect(t.calls).toHaveLength(3);
    expect(t.waits).toEqual([1000, 1000]);
  });

  it("reports a network failure as NETWORK once retries are spent", async () => {
    const t = transport(() => {
      throw new TypeError("connection refused");
    });
    const error = await caught(t.transport.call("agent.catalog"));
    expect(error).toMatchObject({ code: "NETWORK", status: 0 });
    expect(error.message).toContain("connection refused");
    expect(t.calls).toHaveLength(4);
  });

  it("does not wait for a Retry-After longer than the cap", async () => {
    const t = transport(() =>
      fail(429, "RATE_LIMITED", "later", undefined, { "retry-after": "300" }),
    );
    const error = await caught(t.transport.call("agent.catalog"));
    expect(error).toMatchObject({ code: "RATE_LIMITED", retryAfterMs: 300_000 });
    expect(t.calls).toHaveLength(1);
    expect(t.waits).toEqual([]);
  });

  it("turns retrying off with maxRetries 0", async () => {
    const t = transport(() => fail(503, "INTERNAL"), { retry: { maxRetries: 0 } });
    await t.transport.call("agent.catalog").catch(() => undefined);
    expect(t.calls).toHaveLength(1);
  });

  it("parses Retry-After seconds and ignores other forms", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter("0")).toBe(0);
    expect(parseRetryAfter("1.5")).toBe(1500);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("Wed, 21 Oct 2026 07:28:00 GMT")).toBeUndefined();
  });
});
