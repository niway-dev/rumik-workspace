import { RELAY_PATH } from "./paths";
import { scrubDeep } from "./scrub";

// The Worker side of telemetry: docs/features/telemetry.md.
const DEFAULT_HOST = "https://us.i.posthog.com";
const MAX_RELAY_BYTES = 1_000_000;

export type FailureDetails = { area: string; method: string; status: number; durationMs: number };

/** The first part of the path, which never names a workspace, a person or a token. */
export function areaOf(pathname: string): string {
  const [first = "", second, third] = pathname.split("/").filter(Boolean);
  if (first === "api" && second === "auth") {
    return third && /^[a-z-]+$/.test(third) ? `/api/auth/${third}` : "/api/auth";
  }
  return `/${first}`;
}

/** A browser names the page a request comes from; old ones send only `Origin`. */
function isFromThisApp(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  return request.headers.get("origin") === new URL(request.url).origin;
}

/** The body as text, or `null` as soon as it passes the limit. */
async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_RELAY_BYTES) return null;
  const reader = request.body?.getReader();
  if (reader === undefined) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_RELAY_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

const answer = (status: number) => new Response(null, { status });

export type ServerTelemetry = ReturnType<typeof createServerTelemetry>;

export function createServerTelemetry({
  key,
  host,
  send = fetch,
}: {
  key: string;
  host?: string;
  send?: typeof fetch;
}) {
  const target = (host || DEFAULT_HOST).replace(/\/+$/, "");

  async function open() {
    const { PostHog } = await import("posthog-node/edge");
    return new PostHog(key, {
      host: target,
      // A Worker refuses its `fetch` when it is called as a method of another object.
      fetch: ((url: string, init: RequestInit) => send(url, init)) as never,
      disableGeoip: true,
      logs: { serviceName: "rumik-web" },
      disableCompression: true,
      fetchRetryCount: 1,
      fetchRetryDelay: 500,
      beforeSend: (event) =>
        event && { ...event, properties: scrubDeep(event.properties ?? {}) as never },
    });
  }

  return {
    /** Passes the browser's reports on, without its cookies or address. `null`: not a relay call. */
    async relay(request: Request): Promise<Response | null> {
      const { pathname } = new URL(request.url);
      if (pathname !== RELAY_PATH && !pathname.startsWith(`${RELAY_PATH}/`)) return null;
      if (pathname.replace(/\/$/, "") !== `${RELAY_PATH}/batch`) return answer(404);
      if (request.method !== "POST") return answer(405);
      if (!isFromThisApp(request)) return answer(403);
      const body = await readBody(request);
      if (body === null) return answer(413);
      try {
        if ((JSON.parse(body) as { api_key?: unknown }).api_key !== key) return answer(403);
      } catch {
        return answer(400);
      }
      try {
        const upstream = await send(`${target}/batch/`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: { "Content-Type": "application/json" },
        });
      } catch {
        return answer(502);
      }
    },

    /** One client per failure: a Worker cannot share a connection between requests. */
    async failure(details: FailureDetails, error?: unknown): Promise<void> {
      try {
        const client = await open();
        if (error !== undefined) {
          client.captureException(error, { properties: { source: "worker", ...details } });
        }
        client.captureLog({
          body: error === undefined ? "Server error response" : "Unhandled web request error",
          level: "error",
          attributes: details,
        });
        await client.shutdown();
      } catch {
        // Telemetry never breaks a request.
      }
    },
  };
}
