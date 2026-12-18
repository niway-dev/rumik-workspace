import type { RumikApiError } from "../src/errors";
import type { FetchLike } from "../src/transport";

export const KEY = `rmk_${"a".repeat(43)}`;
export const BASE = "https://example.convex.site";

export type Call = { url: string; route: string; headers: Record<string, string>; body: any };

export const ok = (data: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify({ data }), { status: 200, ...init });

export const fail = (
  status: number,
  code: string,
  message = "failed",
  data?: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify({ error: { code, message, ...(data ? { data } : {}) } }), {
    status,
    headers,
  });

/** A fetch that records every call and answers with the next queued response (or `handler`). */
export function fakeFetch(handler: (call: Call, index: number) => Response | Promise<Response>): {
  fetch: FetchLike;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const headers = Object.fromEntries(
      Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const call: Call = {
      url,
      route: url.split("/agent/v1/")[1] ?? "",
      headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body as string),
    };
    calls.push(call);
    return await handler(call, calls.length - 1);
  };
  return { fetch, calls };
}

export const noSleep = () => {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
};

export const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Await a promise that must reject, and return the error typed as RumikApiError. */
export async function caught(promise: Promise<unknown>): Promise<RumikApiError> {
  try {
    await promise;
  } catch (error) {
    return error as RumikApiError;
  }
  throw new Error("expected the promise to reject");
}
