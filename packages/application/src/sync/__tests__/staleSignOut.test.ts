import { TransportError } from "@rumik/domain/repositories";
import { describe, expect, it } from "vitest";
import { deferred, emptyPull, pending, settle, setup, warmCurrent } from "./helpers";

// A host runs one round without an identity to say why the changes wait, and starts the engine when
// the identity returns: that round may still be waiting for its answer.
describe("a signed-out round that ends after the engine started", () => {
  async function waitingRound() {
    const { store, transport, engine } = setup();
    await warmCurrent(store, 1, { "team:A": 1 });
    await store.enqueue(pending("op-1", "team:A"));
    const answer = deferred<ReturnType<typeof emptyPull>>();
    let pulls = 0;
    transport.onPull = () => {
      pulls += 1;
      return pulls === 1 ? answer.promise : emptyPull(1, ["team:A"]);
    };
    return { store, transport, engine, signOut: () => answer.reject(signedOut()) };
  }
  const signedOut = () => new TransportError("UNAUTHENTICATED", "no token");

  it("does not stop it, and the queue is pushed", async () => {
    const { store, transport, engine, signOut } = await waitingRound();
    void engine.syncOnce();
    await settle();
    engine.start();
    signOut();
    await settle();
    await engine.idle();

    expect(await store.listOutbox()).toEqual([]);
    expect(engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
    expect(transport.unwatched).toBe(0);
  });

  it("does not stop it after a stop and a start either", async () => {
    const { store, engine, signOut } = await waitingRound();
    engine.start();
    void engine.syncOnce();
    await settle();
    engine.stop();
    engine.start();
    signOut();
    await settle();
    await engine.idle();

    expect(await store.listOutbox()).toEqual([]);
    expect(engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
  });
});
