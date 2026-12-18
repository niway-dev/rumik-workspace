import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  convergedTexts,
  createClient,
  createServer,
  docOf,
  quiesce,
  settle,
  type Client,
  type Server,
} from "./block-move-harness";

/**
 * Two-client collision experiment of the docs editor spec (execution order steps 2-4, AC9-AC10).
 * Real `createOtSyncController` and `prosemirror-collab` rebase over a server with the component's
 * exact submit rule (`block-move-harness.ts`). Three encodings of "move B after C":
 *
 *   - naive    delete B, insert B after C (what a first implementation writes);
 *   - retained `planBlockMove` applied like typing: the controller rebases it blindly;
 *   - guarded  `commitBlockMove`: validated and submitted at the head version.
 *
 * Every test ends with the same four checks: the clients converge, the persisted body (the log
 * replayed, as `materializeOt` does) equals them, the exported Markdown lists the blocks in that
 * order, and a client that reloads gets the same document.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const markdownOfTexts = (texts: string[]) => `${texts.join("\n\n")}\n`;

async function finish(server: Server, ...clients: Client[]): Promise<string[]> {
  await quiesce(...clients);
  const texts = convergedTexts(server, ...clients);
  // A trailing empty paragraph is written as one more blank line (docs-bank Markdown rules).
  const trailing = texts.at(-1) === "" ? "\n" : "";
  expect(server.markdown()).toBe(
    markdownOfTexts(texts.filter((text, i) => text !== "" || i < texts.length - 1)) + trailing,
  );
  const reloaded = createClient(server, "reload");
  expect(reloaded.texts()).toEqual(texts);
  reloaded.dispose();
  for (const client of clients) client.dispose();
  return texts;
}

function pair(initial: Array<string> = ["A", "B", "C"], options?: { history?: boolean }) {
  const server = createServer(docOf(...initial));
  const mover = createClient(server, "mover", options);
  const editor = createClient(server, "editor", options);
  return { server, mover, editor };
}

type Encoding = "naive" | "retained" | "guarded";
async function move(client: Client, encoding: Encoding, from: number, to: number) {
  if (encoding === "naive") return client.moveNaive(from, to);
  if (encoding === "retained") return client.moveRetained(from, to);
  return client.moveGuarded(from, to);
}

describe("step 2: B moves after C while the other writer changes B to B2", () => {
  // The accepted outcomes are A, C, B2 (or a visibly cancelled move with A, B2, C). Anything else
  // is a lost edit. The naive encoding loses it in every arrival order; the other two never do.
  const arrivals: Array<{
    name: string;
    run(x: ReturnType<typeof pair>, encoding: Encoding): Promise<void>;
  }> = [
    {
      name: "the edit reached the server first and the mover is behind",
      async run({ mover, editor }, encoding) {
        editor.append(1, "2");
        await editor.send();
        await move(mover, encoding, 1, 2);
        await mover.send();
      },
    },
    {
      name: "the move reached the server first and the edit is still unsent",
      async run({ mover, editor }, encoding) {
        editor.append(1, "2");
        await move(mover, encoding, 1, 2);
        await mover.send();
        await editor.send();
      },
    },
    {
      name: "the edit is on its way to the server when the move is accepted",
      async run({ mover, editor }, encoding) {
        editor.append(1, "2");
        const release = editor.hold("before");
        const sending = editor.send();
        await settle();
        await move(mover, encoding, 1, 2);
        await mover.send();
        release();
        await sending;
      },
    },
    {
      name: "the server took the edit but its acknowledgement has not arrived",
      async run({ mover, editor }, encoding) {
        editor.append(1, "2");
        const release = editor.hold("after");
        const sending = editor.send();
        await settle();
        await move(mover, encoding, 1, 2);
        await mover.send();
        release();
        await sending;
      },
    },
    {
      name: "the move itself awaits acknowledgement while the edit lands",
      async run({ mover, editor }, encoding) {
        if (encoding === "guarded") {
          // A guarded move has no pending state: it is submitted at the head or not at all.
          editor.append(1, "2");
          await editor.send();
          await mover.moveGuarded(1, 2);
          return;
        }
        await move(mover, encoding, 1, 2);
        const release = mover.hold("before");
        const sending = mover.send();
        await settle();
        editor.append(1, "2");
        await editor.send();
        release();
        await sending;
      },
    },
  ];

  for (const arrival of arrivals) {
    describe(arrival.name, () => {
      for (const encoding of ["retained", "guarded"] as const) {
        it(`${encoding}: both clients keep the move and the edit`, async () => {
          const x = pair();
          await arrival.run(x, encoding);
          expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B2"]);
        });
      }
      it("naive delete + insert: the edit is lost and both clients agree on the loss", async () => {
        const x = pair();
        await arrival.run(x, "naive");
        // KNOWN UNSAFE: this is the hazard the spec names. The clients converge, which hides it.
        expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
      });
    });
  }
});

describe("step 2b: the edit is in the block the move crosses (C becomes C2)", () => {
  it("guarded, edit already confirmed: the copy carries C2", async () => {
    const x = pair();
    x.editor.append(2, "2");
    await x.editor.send();
    expect((await x.mover.moveGuarded(1, 2)).status).toBe("moved");
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C2", "B"]);
  });

  it("retained and unguarded, edit already confirmed: KNOWN UNSAFE, the rebase copies the old C", async () => {
    const x = pair();
    x.mover.moveRetained(1, 2);
    x.editor.append(2, "2");
    await x.editor.send();
    await x.mover.send();
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
  });

  it("guarded, edit still unsent on the other client: KNOWN UNSAFE, the other rebase drops it", async () => {
    const x = pair();
    x.editor.append(2, "2");
    expect((await x.mover.moveGuarded(1, 2)).status).toBe("moved");
    await x.editor.send();
    // Nothing the mover can read says the edit exists; the editor's own rebase discards it, and
    // the editor's screen shows C again without a message. This is why collaboration stays off.
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
  });

  it("naive keeps the crossed edit and loses the moved one: no encoding keeps both without a guard", async () => {
    const x = pair();
    x.editor.append(2, "2");
    x.mover.moveNaive(1, 2);
    await x.mover.send();
    await x.editor.send();
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C2", "B"]);
  });
});

describe("step 3: identical text, deleted places, competing moves", () => {
  it("follows the original block by position when three paragraphs read the same", async () => {
    const x = pair(["x", "x", "x"]);
    // The editor marks the SECOND x; the mover moves the FIRST x to the end.
    x.editor.append(1, "!");
    await x.editor.send();
    expect((await x.mover.moveGuarded(0, 2)).status).toBe("moved");
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["x!", "x", "x"]);
  });

  it("keeps the identity of a block when an identical one is deleted above it", async () => {
    const x = pair(["x", "x", "y"]);
    const intent = x.mover.intentFor(1, 2);
    x.editor.remove(0);
    await x.editor.send();
    const result = await x.mover.commit(intent);
    expect(result.status).toBe("moved");
    // The first x went away; the second x (the one asked for) crossed y.
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["y", "x"]);
  });

  it("cancels visibly when the destination block was deleted", async () => {
    const x = pair();
    x.editor.remove(2);
    await x.editor.send();
    const result = await x.mover.moveGuarded(1, 2);
    expect(result).toEqual({ status: "cancelled", reason: "destination-gone" });
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "B"]);
  });

  it("a deleted source stays deleted (guarded, delete confirmed first)", async () => {
    const x = pair();
    x.editor.remove(1);
    await x.editor.send();
    const result = await x.mover.moveGuarded(1, 2);
    expect(result).toEqual({ status: "cancelled", reason: "source-gone" });
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C"]);
  });

  it("naive resurrects a deleted source", async () => {
    const x = pair();
    x.editor.remove(1);
    await x.editor.send();
    x.mover.moveNaive(1, 2);
    await x.mover.send();
    // KNOWN UNSAFE: the insert half of the move brings the deleted paragraph back.
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
  });

  it("retained and unguarded: a pending move over a deleted source leaves an empty paragraph behind (KNOWN UNSAFE)", async () => {
    const x = pair();
    x.editor.remove(1);
    await x.editor.send();
    x.mover.moveRetained(1, 2);
    await x.mover.send();
    // The deleted block does not come back, but the move's empty shell does: a ghost paragraph.
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", ""]);
  });

  it("retained and unguarded: a pending move resurrects a crossed block the other writer deleted", async () => {
    const x = pair();
    x.editor.remove(2);
    await x.editor.send();
    x.mover.moveRetained(1, 2);
    await x.mover.send();
    // KNOWN UNSAFE: the copy of C in the move's slice puts the deleted block back.
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
  });

  it("guarded, delete still unsent on the other client: KNOWN UNSAFE, the delete is dropped", async () => {
    const x = pair();
    x.editor.remove(1);
    expect((await x.mover.moveGuarded(1, 2)).status).toBe("moved");
    await x.editor.send();
    // The delete was an edit the mover could not see. The block the editor deleted comes back.
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
  });

  it("competing guarded moves: the second follows the block through the first and both apply", async () => {
    const x = pair();
    const second = x.editor.intentFor(1, 0); // B before A
    expect((await x.mover.moveGuarded(1, 2)).status).toBe("moved"); // B after C
    expect((await x.editor.commit(second)).status).toBe("moved");
    // No duplicate and no loss: the moves were applied one after the other.
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["B", "A", "C"]);
  });

  it("competing guarded moves that cannot both hold: the later one cancels visibly", async () => {
    const x = pair();
    const second = x.editor.intentFor(0, 1); // A after B
    expect((await x.mover.moveGuarded(1, 0)).status).toBe("moved"); // B before A
    const result = await x.editor.commit(second);
    // A was rewritten by the first move (it is the block B crossed), so its anchor is gone.
    expect(result).toEqual({ status: "cancelled", reason: "source-gone" });
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["B", "A", "C"]);
  });

  it("competing pending moves (retained): converge with no duplicate, no lost block", async () => {
    const x = pair();
    x.mover.moveRetained(1, 2);
    x.editor.moveRetained(1, 0);
    await x.mover.send();
    await x.editor.send();
    const texts = await finish(x.server, x.mover, x.editor);
    expect([...texts].sort()).toEqual(["A", "B", "C"]);
  });
});

describe("step 3: a second writer joins, reconnect, undo", () => {
  it("a writer who joins while the move is on its way converges with the move and later edits", async () => {
    const x = pair();
    const release = x.mover.hold("before");
    x.mover.moveRetained(1, 2);
    const sending = x.mover.send();
    await settle();
    const joiner = createClient(x.server, "joiner"); // opens the pre-move document
    release();
    await sending;
    joiner.append(1, "2");
    await joiner.send();
    expect(await finish(x.server, x.mover, x.editor, joiner)).toEqual(["A", "C", "B2"]);
  });

  it("a writer who joins after the move reads the moved order", async () => {
    const x = pair();
    expect((await x.mover.moveGuarded(1, 2)).status).toBe("moved");
    const joiner = createClient(x.server, "joiner");
    expect(joiner.texts()).toEqual(["A", "C", "B"]);
    joiner.append(2, "2");
    await joiner.send();
    expect(await finish(x.server, x.mover, x.editor, joiner)).toEqual(["A", "C", "B2"]);
  });

  it("reconnect: an edit typed offline in the moved block lands in the moved block", async () => {
    const x = pair();
    x.editor.net.offline = true;
    x.editor.append(1, "2");
    await x.editor.send().catch(() => {});
    expect((await x.mover.moveGuarded(1, 2)).status).toBe("moved");
    x.editor.net.offline = false;
    await vi.advanceTimersByTimeAsync(1_000); // the controller retries a failed send once a second
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B2"]);
  });

  it("reconnect: a guarded move refuses visibly while offline and changes nothing", async () => {
    const x = pair();
    x.mover.net.offline = true;
    const result = await x.mover.moveGuarded(1, 2).catch(() => ({ status: "threw" }));
    expect(result).toMatchObject({ status: "cancelled" });
    expect(x.mover.texts()).toEqual(["A", "B", "C"]);
    expect(x.mover.pending()).toBe(0);
    x.mover.net.offline = false;
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "B", "C"]);
  });

  it("reconnect: a retained move made offline loses a crossed edit made meanwhile (KNOWN UNSAFE)", async () => {
    const x = pair();
    x.mover.net.offline = true;
    x.mover.moveRetained(1, 2);
    x.editor.append(2, "2");
    await x.editor.send();
    x.mover.net.offline = false;
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
  });

  it("typing in the moved block while the guarded commit is in flight survives", async () => {
    const x = pair();
    await x.mover.send();
    const intent = x.mover.intentFor(1, 2);
    const release = x.mover.hold("before");
    const committing = x.mover.commit(intent);
    await settle();
    x.mover.append(1, "!"); // typed after the move was validated, before it was accepted
    release();
    const result = await committing;
    expect(result).toMatchObject({ status: "moved", droppedLocalSteps: 0 });
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B!"]);
  });

  it("typing in the crossed block while the guarded commit is in flight is reported as dropped", async () => {
    const x = pair();
    const intent = x.mover.intentFor(1, 2);
    const release = x.mover.hold("before");
    const committing = x.mover.commit(intent);
    await settle();
    x.mover.append(2, "!");
    release();
    const result = await committing;
    // Not silent: the commit reports it, so the host can say so. The text itself is gone.
    expect(result).toMatchObject({ status: "moved", droppedLocalSteps: 1 });
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
  });

  it("an accepted move whose read-back fails is reported as pending sync, not cancelled", async () => {
    const x = pair();
    const intent = x.mover.intentFor(1, 2);
    const release = x.mover.hold("after");
    const committing = x.mover.commit(intent);
    await settle();
    await x.mover.pull(); // the controller reads the accepted move first: the version moved on
    x.mover.net.offline = true; // so the late catch-up has to ask again, and it cannot
    release();
    const result = await committing;
    expect(result).toMatchObject({ status: "moved", pendingSync: true, droppedLocalSteps: 0 });
    x.mover.net.offline = false;
    expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
  });

  describe("undo", () => {
    it("a writer's own undo after the other writer's move edits the moved block", async () => {
      const x = pair(["A", "B", "C"], { history: true });
      x.editor.append(1, "2");
      await x.editor.send();
      expect((await x.mover.moveGuarded(1, 2)).status).toBe("moved");
      await x.editor.pull();
      x.editor.undo();
      expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C", "B"]);
    });

    it("history undo of a retained move after a remote edit in the moved block keeps the edit", async () => {
      const x = pair(["A", "B", "C"], { history: true });
      x.mover.moveRetained(1, 2);
      await x.mover.send();
      await x.editor.pull();
      x.editor.append(2, "2");
      await x.editor.send();
      await x.mover.pull();
      x.mover.undo();
      expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "B2", "C"]);
    });

    it("history undo of a retained move after a remote edit in the crossed block loses it (KNOWN UNSAFE)", async () => {
      const x = pair(["A", "B", "C"], { history: true });
      x.mover.moveRetained(1, 2);
      await x.mover.send();
      await x.editor.pull();
      x.editor.append(1, "2"); // C is at index 1 now
      await x.editor.send();
      await x.mover.pull();
      x.mover.undo();
      expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "B", "C"]);
    });

    it("undo as a forward move keeps the other writer's text in the crossed block", async () => {
      const x = pair();
      const moved = await x.mover.moveGuarded(1, 2);
      if (moved.status !== "moved" || moved.undo === null) throw new Error("expected a move");
      await x.editor.pull();
      x.editor.append(1, "2"); // C at index 1
      await x.editor.send();
      const undone = await x.mover.commit(moved.undo);
      expect(undone.status).toBe("moved");
      expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "B", "C2"]);
    });

    it("undo of a move whose block was deleted meanwhile cancels and the block stays deleted", async () => {
      const x = pair();
      const moved = await x.mover.moveGuarded(1, 2);
      if (moved.status !== "moved" || moved.undo === null) throw new Error("expected a move");
      await x.editor.pull();
      x.editor.remove(2); // B, now last
      await x.editor.send();
      const undone = await x.mover.commit(moved.undo);
      expect(undone).toEqual({ status: "cancelled", reason: "source-gone" });
      expect(await finish(x.server, x.mover, x.editor)).toEqual(["A", "C"]);
    });
  });
});
