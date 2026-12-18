import {
  TransportError,
  type BootstrapResult,
  type FetchRootResult,
  type ISyncTransport,
  type SyncHeadsResult,
  type SyncPullResult,
} from "@rumik/domain/repositories";
import type { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";

/** The part of `ConvexReactClient` the transport uses. */
export type ConvexSyncClient = Pick<
  ConvexReactClient,
  "query" | "mutation" | "action" | "watchQuery" | "connectionState"
>;

const pullRef = makeFunctionReference<"query", Record<string, unknown>, SyncPullResult>(
  "sync:syncPull",
);
const bootstrapRef = makeFunctionReference<"query", Record<string, unknown>, BootstrapResult>(
  "sync:bootstrapScope",
);
const fetchRootRef = makeFunctionReference<"query", Record<string, unknown>, FetchRootResult>(
  "sync:fetchRoot",
);
const headsRef = makeFunctionReference<"query", Record<string, unknown>, SyncHeadsResult>(
  "sync:syncHeads",
);

/**
 * A `ConvexError` from this package's copy of `convex` or from any other. An app bundles its own
 * copy next to this one, and `instanceof` fails across copies: every server error would read as
 * `INTERNAL`, `UNAUTHENTICATED` and `ACCESS_LOST` included. `ConvexError` marks its instances with
 * `Symbol.for("ConvexError")`, a registry symbol that is the same in every copy.
 */
function isConvexError(error: unknown): error is { data: unknown } {
  return (
    error instanceof ConvexError ||
    (typeof error === "object" &&
      error !== null &&
      (error as Record<symbol, unknown>)[Symbol.for("ConvexError")] === true)
  );
}

/**
 * Adapts a Convex client to the sync engine's `ISyncTransport`. Imports no generated `api`.
 * Every feed function is workspace-guarded, so `workspaceId` rides on each query.
 */
export function createConvexSyncTransport(
  client: ConvexSyncClient,
  workspaceId: string,
): ISyncTransport {
  const isOnline = () => client.connectionState().isWebSocketConnected;

  function toTransportError(error: unknown): TransportError {
    if (error instanceof TransportError) return error;
    if (isConvexError(error)) {
      const data: unknown = error.data;
      if (typeof data === "object" && data !== null) {
        const { code, message, retryAfterMs } = data as {
          code?: unknown;
          message?: unknown;
          retryAfterMs?: unknown;
        };
        if (typeof code === "string") {
          const wait =
            typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
              ? retryAfterMs
              : undefined;
          return new TransportError(code, typeof message === "string" ? message : code, wait);
        }
      }
      return new TransportError("INTERNAL", "The server rejected the request");
    }
    const message = error instanceof Error ? error.message : "Sync request failed";
    return new TransportError(isOnline() ? "INTERNAL" : "OFFLINE", message);
  }

  async function wrap<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw toTransportError(error);
    }
  }

  /** A query on a closed socket would wait for a reconnect: fail fast so the engine goes offline. */
  function read<T>(ref: Parameters<ConvexSyncClient["query"]>[0], args: object): Promise<T> {
    return wrap(async () => {
      if (!isOnline()) throw new TransportError("OFFLINE", "You are offline");
      return (await client.query(ref, { ...args, workspaceId })) as T;
    });
  }

  return {
    pull: (args) => read<SyncPullResult>(pullRef, args),
    bootstrap: (args) => read<BootstrapResult>(bootstrapRef, args),
    fetchRoot: (args) => read<FetchRootResult>(fetchRootRef, args),
    query: (fn, args) =>
      wrap(async () => {
        if (!isOnline()) throw new TransportError("OFFLINE", "You are offline");
        return await client.query(makeFunctionReference<"query">(fn), { ...args, workspaceId });
      }),
    call: (fn, args) =>
      wrap(async () => {
        if (!isOnline()) throw new TransportError("OFFLINE", "You are offline");
        return await client.mutation(makeFunctionReference<"mutation">(fn), args);
      }),
    isOnline,
    watchHeads(onChange) {
      const watch = client.watchQuery(headsRef, { workspaceId });
      const off = watch.onUpdate(onChange);
      // `onUpdate` does not fire for a query that is already subscribed and loaded.
      try {
        if (watch.localQueryResult() !== undefined) onChange();
      } catch {
        // `localQueryResult` throws when the query failed on the server; the next update retries.
      }
      return off;
    },
  };
}
