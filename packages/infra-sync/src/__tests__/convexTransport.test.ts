import { TransportError } from "@rumik/domain/repositories";
import { ConvexError, type Value } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import { createConvexSyncTransport, type ConvexSyncClient } from "../convex-transport";

const WS = "ws-1";

function fakeClient(overrides: Partial<Record<string, unknown>> = {}) {
  const state = { connected: true };
  const queries: { name: string; args: unknown }[] = [];
  const mutations: { name: string; args: unknown }[] = [];
  const watched: unknown[] = [];
  const watchHandlers: { onUpdate: (cb: () => void) => () => void; result: () => unknown } = {
    onUpdate: () => () => undefined,
    result: () => undefined,
  };
  const client = {
    connectionState: () => ({ isWebSocketConnected: state.connected }),
    query: async (ref: { _name?: string } & Record<symbol, unknown>, args: unknown) => {
      queries.push({ name: refName(ref), args });
      return (overrides.query as (() => unknown) | undefined)?.() ?? { ok: true };
    },
    mutation: async (ref: Record<symbol, unknown>, args: unknown) => {
      mutations.push({ name: refName(ref), args });
      const impl = overrides.mutation as (() => unknown) | undefined;
      return impl ? impl() : "value";
    },
    watchQuery: (_ref: unknown, args: unknown) => {
      watched.push(args);
      return {
        onUpdate: (cb: () => void) => watchHandlers.onUpdate(cb),
        localQueryResult: () => watchHandlers.result(),
      };
    },
  } as unknown as ConvexSyncClient;
  return { client, state, queries, mutations, watched, watchHandlers };
}

/** `makeFunctionReference` stores its name under a symbol key. */
function refName(ref: Record<symbol, unknown>): string {
  const symbol = Object.getOwnPropertySymbols(ref).find((s) => String(s).includes("functionName"));
  return String(symbol === undefined ? "" : ref[symbol]);
}

describe("createConvexSyncTransport", () => {
  it("calls the four feed functions by name", async () => {
    const { client, queries } = fakeClient();
    const transport = createConvexSyncTransport(client, WS);
    await transport.pull({ clientAccessVersion: 1, cursors: {} });
    await transport.bootstrap({ scopeKey: "ws" });
    await transport.fetchRoot({ rootKind: "issue", rootId: "i1" });
    expect(queries.map((q) => q.name)).toEqual([
      "sync:syncPull",
      "sync:bootstrapScope",
      "sync:fetchRoot",
    ]);
  });

  it("runs a named query with the workspace id and maps its errors", async () => {
    const { client, queries, state } = fakeClient({ query: () => ({ rev: 2 }) });
    const transport = createConvexSyncTransport(client, WS);
    expect(await transport.query("bodies:getBody", { rootKind: "issue", rootId: "i1" })).toEqual({
      rev: 2,
    });
    expect(queries).toEqual([
      {
        name: "bodies:getBody",
        args: { rootKind: "issue", rootId: "i1", workspaceId: WS },
      },
    ]);
    // Offline fails fast, like the feed reads.
    state.connected = false;
    await expect(transport.query("bodies:getBody", {})).rejects.toMatchObject({ code: "OFFLINE" });
    // A server ConvexError arrives as a TransportError with its code.
    state.connected = true;
    const failing = createConvexSyncTransport(
      fakeClient({
        query: () => {
          throw new ConvexError({ code: "FORBIDDEN", message: "no" });
        },
      }).client,
      WS,
    );
    await expect(failing.query("bodies:getBody", {})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("sends the workspace id with every feed query and with the heads watch", async () => {
    const { client, queries, watched } = fakeClient();
    const transport = createConvexSyncTransport(client, WS);
    await transport.pull({ clientAccessVersion: 1, cursors: { ws: 3 } });
    await transport.bootstrap({ scopeKey: "ws" });
    await transport.fetchRoot({ rootKind: "issue", rootId: "i1" });
    transport.watchHeads(() => undefined);
    expect(queries.map((q) => q.args)).toEqual([
      { clientAccessVersion: 1, cursors: { ws: 3 }, workspaceId: WS },
      { scopeKey: "ws", workspaceId: WS },
      { rootKind: "issue", rootId: "i1", workspaceId: WS },
    ]);
    expect(watched).toEqual([{ workspaceId: WS }]);
  });

  it("fails reads with OFFLINE while the socket is closed instead of waiting", async () => {
    const { client, state, queries } = fakeClient();
    state.connected = false;
    const transport = createConvexSyncTransport(client, WS);
    for (const read of [
      () => transport.pull({ clientAccessVersion: 0, cursors: {} }),
      () => transport.bootstrap({ scopeKey: "ws" }),
      () => transport.fetchRoot({ rootKind: "issue", rootId: "i1" }),
    ]) {
      await expect(read()).rejects.toMatchObject({ code: "OFFLINE" });
    }
    expect(queries).toEqual([]);
  });

  it("runs a mutation by name and returns its value", async () => {
    const { client, mutations } = fakeClient();
    const transport = createConvexSyncTransport(client, WS);
    await expect(transport.call("issues:update", { a: 1 })).resolves.toBe("value");
    expect(mutations).toEqual([{ name: "issues:update", args: { a: 1 } }]);
  });

  it("turns a ConvexError into a TransportError with its code and message", async () => {
    const { client } = fakeClient({
      query: () => {
        throw new ConvexError({ code: "ACCESS_LOST", message: "gone" });
      },
    });
    const error = await createConvexSyncTransport(client, WS)
      .bootstrap({ scopeKey: "team:A" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransportError);
    expect(error).toMatchObject({ code: "ACCESS_LOST", message: "gone" });
  });

  it("carries a valid retryAfterMs of a recoverable ConvexError and drops an invalid one", async () => {
    const attempt = async (data: Record<string, Value>) => {
      const { client } = fakeClient({
        query: () => {
          throw new ConvexError(data);
        },
      });
      return createConvexSyncTransport(client, WS)
        .bootstrap({ scopeKey: "team:A" })
        .then(
          () => {
            throw new Error("expected a failure");
          },
          (e: unknown) => e as TransportError,
        );
    };

    const limited = await attempt({
      code: "RATE_LIMITED",
      message: "slow down",
      retryAfterMs: 2500,
    });
    expect(limited).toMatchObject({ code: "RATE_LIMITED", retryAfterMs: 2500 });
    expect(await attempt({ code: "MIGRATING", retryAfterMs: 0 })).toMatchObject({
      retryAfterMs: 0,
    });
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "5", null]) {
      const error = await attempt({ code: "RATE_LIMITED", retryAfterMs: bad });
      expect(error.retryAfterMs).toBeUndefined();
    }
    expect((await attempt({ code: "SERVICE_UNAVAILABLE" })).retryAfterMs).toBeUndefined();
  });

  it("reads the code of a ConvexError thrown by another copy of the convex package", async () => {
    // A bundle can hold two copies of `convex` (the app's and this package's), so `instanceof`
    // fails across them; `ConvexError` marks itself with `Symbol.for("ConvexError")` for that.
    class OtherCopyConvexError extends Error {
      name = "ConvexError";
      constructor(readonly data: unknown) {
        super("other copy");
        Object.defineProperty(this, Symbol.for("ConvexError"), { value: true });
      }
    }
    const { client } = fakeClient({
      query: () => {
        throw new OtherCopyConvexError({ code: "UNAUTHENTICATED", message: "Sign in" });
      },
    });
    await expect(
      createConvexSyncTransport(client, WS).pull({ clientAccessVersion: 0, cursors: {} }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED", message: "Sign in" });
  });

  it("maps a ConvexError without a string code to INTERNAL", async () => {
    const { client } = fakeClient({
      query: () => {
        throw new ConvexError({ code: 5 });
      },
    });
    await expect(
      createConvexSyncTransport(client, WS).pull({ clientAccessVersion: 0, cursors: {} }),
    ).rejects.toMatchObject({
      code: "INTERNAL",
    });
    const { client: stringData } = fakeClient({
      query: () => {
        throw new ConvexError("plain");
      },
    });
    await expect(
      createConvexSyncTransport(stringData, WS).pull({ clientAccessVersion: 0, cursors: {} }),
    ).rejects.toMatchObject({
      code: "INTERNAL",
    });
  });

  it("maps any other throw to OFFLINE when disconnected and INTERNAL when connected", async () => {
    const boom = () => {
      throw new Error("socket closed");
    };
    const { client, state } = fakeClient({ query: boom });
    const transport = createConvexSyncTransport(client, WS);
    await expect(transport.fetchRoot({ rootKind: "issue", rootId: "i1" })).rejects.toMatchObject({
      code: "INTERNAL",
    });
    state.connected = false;
    await expect(transport.fetchRoot({ rootKind: "issue", rootId: "i1" })).rejects.toMatchObject({
      code: "OFFLINE",
    });
  });

  it("call throws OFFLINE without calling the server when disconnected", async () => {
    const { client, state, mutations } = fakeClient();
    state.connected = false;
    const transport = createConvexSyncTransport(client, WS);
    expect(transport.isOnline()).toBe(false);
    await expect(transport.call("issues:update", {})).rejects.toMatchObject({ code: "OFFLINE" });
    expect(mutations).toEqual([]);
  });

  describe("watchHeads", () => {
    it("fires on updates and returns the unsubscribe", () => {
      const { client, watchHandlers } = fakeClient();
      const off = vi.fn();
      let registered: (() => void) | undefined;
      watchHandlers.onUpdate = (cb) => {
        registered = cb;
        return off;
      };
      const onChange = vi.fn();
      const unsubscribe = createConvexSyncTransport(client, WS).watchHeads(onChange);
      expect(onChange).not.toHaveBeenCalled();
      registered?.();
      expect(onChange).toHaveBeenCalledTimes(1);
      unsubscribe();
      expect(off).toHaveBeenCalledTimes(1);
    });

    it("fires once at start when a result is already cached", () => {
      const { client, watchHandlers } = fakeClient();
      watchHandlers.result = () => ({ accessVersion: 1, heads: {} });
      const onChange = vi.fn();
      createConvexSyncTransport(client, WS).watchHeads(onChange);
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it("does not fire at start when the cached result throws", () => {
      const { client, watchHandlers } = fakeClient();
      watchHandlers.result = () => {
        throw new Error("server error");
      };
      const onChange = vi.fn();
      expect(() => createConvexSyncTransport(client, WS).watchHeads(onChange)).not.toThrow();
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
