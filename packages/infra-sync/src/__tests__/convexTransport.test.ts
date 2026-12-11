import { TransportError } from "@rumik/domain/repositories";
import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import { createConvexSyncTransport, type ConvexSyncClient } from "../convex-transport";

function fakeClient(overrides: Partial<Record<string, unknown>> = {}) {
  const state = { connected: true };
  const queries: { name: string; args: unknown }[] = [];
  const mutations: { name: string; args: unknown }[] = [];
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
    watchQuery: () => ({
      onUpdate: (cb: () => void) => watchHandlers.onUpdate(cb),
      localQueryResult: () => watchHandlers.result(),
    }),
  } as unknown as ConvexSyncClient;
  return { client, state, queries, mutations, watchHandlers };
}

/** `makeFunctionReference` stores its name under a symbol key. */
function refName(ref: Record<symbol, unknown>): string {
  const symbol = Object.getOwnPropertySymbols(ref).find((s) => String(s).includes("functionName"));
  return String(symbol === undefined ? "" : ref[symbol]);
}

describe("createConvexSyncTransport", () => {
  it("calls the four feed functions by name", async () => {
    const { client, queries } = fakeClient();
    const transport = createConvexSyncTransport(client);
    await transport.pull({ clientAccessVersion: 1, cursors: {} });
    await transport.bootstrap({ scopeKey: "ws" });
    await transport.fetchRoot({ rootKind: "issue", rootId: "i1" });
    expect(queries.map((q) => q.name)).toEqual([
      "sync:syncPull",
      "sync:bootstrapScope",
      "sync:fetchRoot",
    ]);
  });

  it("runs a mutation by name and returns its value", async () => {
    const { client, mutations } = fakeClient();
    const transport = createConvexSyncTransport(client);
    await expect(transport.call("issues:update", { a: 1 })).resolves.toBe("value");
    expect(mutations).toEqual([{ name: "issues:update", args: { a: 1 } }]);
  });

  it("turns a ConvexError into a TransportError with its code and message", async () => {
    const { client } = fakeClient({
      query: () => {
        throw new ConvexError({ code: "ACCESS_LOST", message: "gone" });
      },
    });
    const error = await createConvexSyncTransport(client)
      .bootstrap({ scopeKey: "team:A" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransportError);
    expect(error).toMatchObject({ code: "ACCESS_LOST", message: "gone" });
  });

  it("maps a ConvexError without a string code to INTERNAL", async () => {
    const { client } = fakeClient({
      query: () => {
        throw new ConvexError({ code: 5 });
      },
    });
    await expect(
      createConvexSyncTransport(client).pull({ clientAccessVersion: 0, cursors: {} }),
    ).rejects.toMatchObject({
      code: "INTERNAL",
    });
    const { client: stringData } = fakeClient({
      query: () => {
        throw new ConvexError("plain");
      },
    });
    await expect(
      createConvexSyncTransport(stringData).pull({ clientAccessVersion: 0, cursors: {} }),
    ).rejects.toMatchObject({
      code: "INTERNAL",
    });
  });

  it("maps any other throw to OFFLINE when disconnected and INTERNAL when connected", async () => {
    const boom = () => {
      throw new Error("socket closed");
    };
    const { client, state } = fakeClient({ query: boom });
    const transport = createConvexSyncTransport(client);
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
    const transport = createConvexSyncTransport(client);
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
      const unsubscribe = createConvexSyncTransport(client).watchHeads(onChange);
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
      createConvexSyncTransport(client).watchHeads(onChange);
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it("does not fire at start when the cached result throws", () => {
      const { client, watchHandlers } = fakeClient();
      watchHandlers.result = () => {
        throw new Error("server error");
      };
      const onChange = vi.fn();
      expect(() => createConvexSyncTransport(client).watchHeads(onChange)).not.toThrow();
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
