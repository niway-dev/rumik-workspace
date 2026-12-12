import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IndexedDbLocalStore } from "@rumik/infra-sync";
import { FakeLocks } from "@rumik/infra-sync/testing";
import { openWebReplica } from "../open-web-replica";

const profile = { deploymentUrl: "https://dev.convex.cloud", userId: "u1", workspaceId: "w1" };
const locks = new FakeLocks();

beforeEach(() => {
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
});
afterEach(() => {
  Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
});

describe("openWebReplica", () => {
  it("runs an adoption that landed before the handler was set as soon as it is set", async () => {
    const open = await IndexedDbLocalStore.open({ ...profile, locks });
    await open.enqueue({
      operationId: "op1",
      fn: "issues:updateIssue",
      args: { operationId: "op1" },
      scopeKey: "team:A",
      createdAt: 1,
      attempts: 0,
    });
    const replica = await openWebReplica(profile, () => false);
    expect(replica.restored).toBe(0);

    // The other tab closes before the provider has set its handler.
    await open.close();
    await vi.waitFor(async () => expect(await replica.store.listOutbox()).toHaveLength(1));

    const handler = vi.fn();
    replica.setOnAdopted(handler);
    expect(handler).toHaveBeenCalledTimes(1);
    await replica.close();
  });

  it("drains before it closes the store", async () => {
    const replica = await openWebReplica(profile, () => false);
    const order: string[] = [];
    const store = replica.store as IndexedDbLocalStore;
    const close = store.close.bind(store);
    vi.spyOn(store, "close").mockImplementation(async () => {
      order.push("store closes");
      await close();
    });
    replica.setDrain(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("drained");
    });
    await replica.close();
    expect(order).toEqual(["drained", "store closes"]);
  });
});
