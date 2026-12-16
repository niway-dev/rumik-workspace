import { signBody } from "../../src/signature";
import { handleIngest, type IngestDeps } from "../../src/ingest";
import { createMockD1, type MockD1 } from "./sqliteD1";
import { createMockR2, type MockR2 } from "./memoryR2";

export const DEPLOYMENT = "happy-animal-123";
export const SECRET = "whsec_test_secret";
export const WS_A = "0197a1c2-0000-7000-8000-00000000000a";
export const WS_B = "0197a1c2-0000-7000-8000-00000000000b";
/** 2026-12-16T13:30:00Z */
export const NOW = Date.UTC(2026, 11, 16, 13, 30, 0);
export const HOUR_13 = Date.UTC(2026, 11, 16, 13);
export const DAY = Date.UTC(2026, 11, 16);

export type Json = Record<string, unknown>;

export function functionExecution(requestId: string, overrides: Json = {}): Json {
  return {
    topic: "function_execution",
    timestamp: NOW,
    convex: { deployment_name: DEPLOYMENT, deployment_type: "prod" },
    function: { type: "query", path: "sync:syncPull", request_id: requestId, cached: false },
    status: "success",
    execution_time_ms: 10,
    usage: {
      database_read_bytes: 1000,
      database_write_bytes: 0,
      database_read_documents: 5,
      database_write_documents: 0,
      file_storage_read_bytes: 0,
      file_storage_write_bytes: 0,
    },
    ...overrides,
  };
}

export function meterConsole(requestId: string, ws = WS_A, act = "member", op = "read"): Json {
  return {
    topic: "console",
    timestamp: NOW,
    convex: { deployment_name: DEPLOYMENT },
    function: { path: "sync:syncPull", request_id: requestId },
    log_level: "LOG",
    message: JSON.stringify({ _m: 1, ws, act, op }),
  };
}

export type TestWorld = {
  db: MockD1;
  r2: MockR2;
  deps: IngestDeps;
  waits: Promise<unknown>[];
  /** Resolves every `ctx.waitUntil` promise registered so far. */
  flush(): Promise<void>;
  setNow(ms: number): void;
  post(
    body: unknown,
    init?: { headers?: Record<string, string>; secret?: string },
  ): Promise<Response>;
  postRaw(body: BodyInit, headers?: Record<string, string>): Promise<Response>;
};

export async function createWorld(
  secrets: Record<string, string> = { [DEPLOYMENT]: SECRET },
): Promise<TestWorld> {
  const db = await createMockD1();
  const r2 = createMockR2();
  let now = NOW;
  const deps: IngestDeps = { db, archive: r2, secrets, now: () => now };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };

  const send = (body: BodyInit, headers: Record<string, string>) =>
    handleIngest(
      new Request("https://metering.test/ingest/convex-logs", {
        method: "POST",
        headers,
        body,
        // Node requires this to send a stream body; Workers streams without it.
        ...(typeof body === "object" && "getReader" in body ? { duplex: "half" } : {}),
      } as RequestInit),
      deps,
      ctx,
    );

  return {
    db,
    r2,
    deps,
    waits,
    flush: async () => {
      await Promise.allSettled(waits);
    },
    setNow: (ms) => {
      now = ms;
    },
    post: async (body, init = {}) => {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      const signature = await signBody(text, init.secret ?? SECRET);
      return send(text, { "x-webhook-signature": signature, ...init.headers });
    },
    postRaw: (body, headers = {}) => send(body, headers),
  };
}

export const rows = <T = Json>(db: MockD1, sql: string, ...params: unknown[]): T[] =>
  db.query<T>(sql, ...params);
