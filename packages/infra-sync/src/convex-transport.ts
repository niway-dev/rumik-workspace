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
  "query" | "mutation" | "watchQuery" | "connectionState"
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
const headsRef = makeFunctionReference<"query", Record<string, never>, SyncHeadsResult>(
  "sync:syncHeads",
);

/** Adapts a Convex client to the sync engine's `ISyncTransport`. Imports no generated `api`. */
export function createConvexSyncTransport(client: ConvexSyncClient): ISyncTransport {
  const isOnline = () => client.connectionState().isWebSocketConnected;

  function toTransportError(error: unknown): TransportError {
    if (error instanceof TransportError) return error;
    if (error instanceof ConvexError) {
      const data: unknown = error.data;
      if (typeof data === "object" && data !== null) {
        const { code, message } = data as { code?: unknown; message?: unknown };
        if (typeof code === "string") {
          return new TransportError(code, typeof message === "string" ? message : code);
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

  return {
    pull: (args) => wrap(() => client.query(pullRef, args)),
    bootstrap: (args) => wrap(() => client.query(bootstrapRef, args)),
    fetchRoot: (args) => wrap(() => client.query(fetchRootRef, args)),
    call: (fn, args) =>
      wrap(async () => {
        if (!isOnline()) throw new TransportError("OFFLINE", "You are offline");
        return await client.mutation(makeFunctionReference<"mutation">(fn), args);
      }),
    isOnline,
    watchHeads(onChange) {
      const watch = client.watchQuery(headsRef, {});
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
