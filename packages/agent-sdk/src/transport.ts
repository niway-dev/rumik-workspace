import { RumikApiError, localError, toErrorCode } from "./errors";
import { ROUTES, type RouteName } from "./routes";

export type RumikClientKind = "cli" | "mcp";
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type RetryOptions = {
  /** Attempts after the first one. 3 by default; 0 turns retrying off. */
  maxRetries?: number;
  /** First backoff step in milliseconds; each retry doubles it. 500 by default. */
  baseDelayMs?: number;
  /** Longest backoff step in milliseconds. 15 000 by default. */
  maxDelayMs?: number;
  /** The longest `Retry-After` the SDK will wait for; a longer one fails at once. 60 000 by default. */
  maxRetryAfterMs?: number;
};

export type TransportOptions = {
  /** The Convex site URL, such as `https://example.convex.site`. */
  baseUrl: string;
  /** The agent key, `rmk_` plus 43 characters. It only ever travels in `Authorization`. */
  apiKey: string;
  /** Sent as `Rumik-Client`; the server records it as the source of each write. */
  client?: RumikClientKind;
  fetch?: FetchLike;
  retry?: RetryOptions;
  /** For tests: how a delay is waited. */
  sleep?: (ms: number) => Promise<void>;
  /** For tests: a jitter source in [0, 1). */
  random?: () => number;
  signal?: AbortSignal;
  /** How long one attempt may wait for the response and its body; 30 000 ms by default. */
  timeoutMs?: number;
};

const KEY_SHAPE = /^rmk_[A-Za-z0-9_-]{43}$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_TIMEOUT_MS = 2_147_483_647;
/** A 429 or a gateway answer says "try again"; any other status is final. */
const RETRYABLE_STATUS: ReadonlySet<number> = new Set([429, 502, 503, 504]);

/** The base URL without a trailing slash; `http:` only for a local deployment, so a key never travels in clear text. */
export function normalizeBaseUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw localError(`The server URL "${baseUrl}" is not a valid URL.`, { field: "baseUrl" });
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))) {
    throw localError("The server URL must use https (http is accepted only for localhost).", {
      field: "baseUrl",
    });
  }
  if (url.username !== "" || url.password !== "" || url.search !== "") {
    throw localError("The server URL must not hold credentials or a query.", { field: "baseUrl" });
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Seconds (`Retry-After: 3`) to milliseconds; a date form or garbage is `undefined`. */
export function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header.trim());
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
}

function abortReason(signal: AbortSignal | undefined): unknown {
  if (signal?.reason !== undefined) return signal.reason;
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** Rejects when `signal` aborts even if the underlying promise ignores it. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

type ErrorBody = { error?: { code?: unknown; message?: unknown; data?: unknown } };

async function toApiError(response: Response): Promise<RumikApiError> {
  const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
  const text = await response.text().catch(() => "");
  let parsed: ErrorBody | null = null;
  try {
    parsed = text === "" ? null : (JSON.parse(text) as ErrorBody);
  } catch {
    parsed = null;
  }
  const error = parsed?.error;
  if (error === undefined || typeof error !== "object" || error === null) {
    return new RumikApiError({
      code: response.status >= 500 ? "INTERNAL" : "NETWORK",
      message: `The server answered ${response.status} without an API error body.`,
      status: response.status,
      retryAfterMs,
    });
  }
  const data = (typeof error.data === "object" && error.data !== null ? error.data : {}) as Record<
    string,
    unknown
  >;
  const str = (value: unknown) => (typeof value === "string" ? value : undefined);
  const num = (value: unknown) => (typeof value === "number" ? value : undefined);
  return new RumikApiError({
    code: toErrorCode(error.code),
    message: typeof error.message === "string" ? error.message : "The request failed.",
    status: response.status,
    field: str(data.field),
    reason: str(data.reason),
    currentRev: num(data.currentRev),
    opSeq: num(data.opSeq),
    retryAfterMs,
  });
}

export class Transport {
  readonly baseUrl: string;
  readonly client: RumikClientKind;
  private readonly apiKey: string;
  private readonly doFetch: FetchLike;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxRetryAfterMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly signal: AbortSignal | undefined;
  private readonly timeoutMs: number;

  constructor(options: TransportOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    if (!KEY_SHAPE.test(options.apiKey)) {
      throw localError("The API key must look like rmk_ followed by 43 characters.", {
        field: "apiKey",
      });
    }
    this.apiKey = options.apiKey;
    this.client = options.client ?? "cli";
    this.doFetch = options.fetch ?? ((input, init) => fetch(input, init));
    const retry = options.retry ?? {};
    this.maxRetries = retry.maxRetries ?? 3;
    this.baseDelayMs = retry.baseDelayMs ?? 500;
    this.maxDelayMs = retry.maxDelayMs ?? 15_000;
    this.maxRetryAfterMs = retry.maxRetryAfterMs ?? 60_000;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
    this.signal = options.signal;
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
      throw localError(
        `The request timeout must be a positive number of milliseconds up to ${MAX_TIMEOUT_MS}.`,
        { field: "timeoutMs" },
      );
    }
    this.timeoutMs = timeoutMs;
  }

  /**
   * `POST /agent/v1/<name>` and the `data` of the answer. Every write carries an `operationId` the
   * caller made, so a retry returns the first result and replaying the same body is always safe:
   * network failures, 429 (after `Retry-After`) and 502, 503, 504 are retried with backoff and
   * jitter, the same body each time. Anything else is final.
   */
  async call<T>(name: RouteName, body: Record<string, unknown> = {}): Promise<T> {
    if (!(name in ROUTES)) throw localError(`Unknown route ${name}.`, { field: "route" });
    const url = `${this.baseUrl}/agent/v1/${name}`;
    const payload = JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      if (isAborted(this.signal)) throw abortReason(this.signal);
      let failure: RumikApiError;
      const controller = new AbortController();
      let timedOut = false;
      const onAbort = () => controller.abort(this.signal?.reason);
      if (this.signal !== undefined) {
        this.signal.addEventListener("abort", onAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, this.timeoutMs);
      try {
        try {
          const response = await abortable(
            this.doFetch(url, {
              method: "POST",
              headers: {
                authorization: `Bearer ${this.apiKey}`,
                "content-type": "application/json",
                "rumik-client": this.client,
              },
              body: payload,
              signal: controller.signal,
            }),
            controller.signal,
          );
          if (response.ok) {
            return await abortable(this.parseData<T>(response), controller.signal);
          }
          failure = await abortable(toApiError(response), controller.signal);
          if (!RETRYABLE_STATUS.has(response.status)) throw failure;
        } catch (error) {
          if (timedOut && !isAborted(this.signal)) {
            failure = new RumikApiError({
              code: "NETWORK",
              message: `Request to ${name} timed out after ${this.timeoutMs} ms.`,
              status: 0,
              cause: error,
            });
          } else if (error instanceof RumikApiError) {
            if (error.status !== 0 && !RETRYABLE_STATUS.has(error.status)) throw error;
            failure = error;
          } else if (isAborted(this.signal)) {
            throw error;
          } else {
            failure = new RumikApiError({
              code: "NETWORK",
              message: `Could not reach the server: ${error instanceof Error ? error.message : String(error)}`,
              status: 0,
              cause: error,
            });
          }
        }
      } finally {
        clearTimeout(timer);
        if (this.signal !== undefined) this.signal.removeEventListener("abort", onAbort);
      }
      if (attempt >= this.maxRetries) throw failure;
      const wait = this.delayBefore(attempt, failure.retryAfterMs);
      if (wait === null) throw failure;
      if (isAborted(this.signal)) throw abortReason(this.signal);
      const pending = this.sleep(wait);
      await (this.signal === undefined ? pending : abortable(pending, this.signal));
    }
  }

  /** `null` when the server asked for a wait longer than the SDK accepts. */
  private delayBefore(attempt: number, retryAfterMs: number | undefined): number | null {
    if (retryAfterMs !== undefined)
      return retryAfterMs > this.maxRetryAfterMs ? null : retryAfterMs;
    const step = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** attempt);
    // Jitter in [0.5, 1) of the step, so clients that failed together do not retry together.
    return Math.round(step * (0.5 + this.random() * 0.5));
  }

  private async parseData<T>(response: Response): Promise<T> {
    const text = await response.text();
    try {
      return (JSON.parse(text) as { data: T }).data;
    } catch (cause) {
      throw new RumikApiError({
        code: "NETWORK",
        message: "The server answered 200 with a body that is not the API's JSON.",
        status: response.status,
        cause,
      });
    }
  }
}
