// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withTokenRetry } from "./token-retry";

type Answer = { data?: { token: string } | null; error?: { status: number } | null } | Error;

function clientAnswering(...answers: Answer[]) {
  const token = vi.fn(async (_options?: unknown) => {
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return next;
  });
  const client = {
    useSession: () => ({ data: null, isPending: false }),
    getSession: async () => null,
    convex: { token },
  };
  return { token, retrying: withTokenRetry(client) };
}

const ok = { data: { token: "jwt" }, error: null };

describe("withTokenRetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ["a network failure", new TypeError("Failed to fetch")],
    ["a server failure", { data: null, error: { status: 503 } }],
    ["a rate limit", { data: null, error: { status: 429 } }],
  ])("asks again after %s instead of answering without a token", async (_name, failure) => {
    const { token, retrying } = clientAnswering(failure, failure, ok);
    const answer = retrying.convex.token();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(answer).resolves.toEqual(ok);
    expect(token).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["the session is over", { data: null, error: { status: 401 } }],
    ["there is no token", { data: null, error: null }],
  ])("answers at once when %s", async (_name, final) => {
    const { token, retrying } = clientAnswering(final);
    await expect(retrying.convex.token()).resolves.toEqual(final);
    expect(token).toHaveBeenCalledTimes(1);
  });

  it("waits at most 30 seconds between attempts, however long the outage", async () => {
    const { token, retrying } = clientAnswering(new TypeError("Failed to fetch"));
    void retrying.convex.token();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const before = token.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(token.mock.calls.length).toBe(before + 1);
  });

  it("asks at once when the browser comes back online", async () => {
    const page = new EventTarget();
    vi.stubGlobal("window", page);
    const failure = new TypeError("Failed to fetch");
    const { token, retrying } = clientAnswering(failure, failure, failure, failure, failure, ok);
    const answer = retrying.convex.token();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(token).toHaveBeenCalledTimes(5);
    page.dispatchEvent(new Event("online"));
    await expect(answer).resolves.toEqual(ok);
  });

  it("gives every attempt a timeout, so a request that hangs after a wake is retried", async () => {
    const { token, retrying } = clientAnswering(ok);
    await retrying.convex.token({ fetchOptions: { throw: false } });
    expect(token).toHaveBeenCalledWith({ fetchOptions: { throw: false, timeout: 10_000 } });
  });
});
