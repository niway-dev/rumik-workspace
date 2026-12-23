import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useOptimisticTags } from "./use-optimistic-tags";

/** A write the test settles by hand, in the order the hook sends them. */
function server() {
  const writes: { tags: string[]; resolve(): void; reject(): void }[] = [];
  const write = (tags: string[]) =>
    new Promise<void>((resolve, reject) => {
      writes.push({ tags, resolve, reject: () => reject(new Error("refused")) });
    });
  return { writes, write };
}

function render(initial: string[], docId = "d1") {
  const { writes, write } = server();
  const hook = renderHook(
    (props: { docId: string; tags: string[] }) => useOptimisticTags(props.docId, props.tags, write),
    { initialProps: { docId, tags: initial } },
  );
  const sent = () => writes.map((entry) => entry.tags);
  const settle = (index: number, outcome: "resolve" | "reject" = "resolve") =>
    act(async () => {
      writes[index]![outcome]();
    });
  const arrive = (tags: string[], id = docId) => hook.rerender({ docId: id, tags });
  const change = (tags: string[]) => act(async () => hook.result.current.change(tags));
  const shown = () => hook.result.current.tags;
  return { sent, settle, arrive, change, shown };
}

describe("useOptimisticTags", () => {
  it("shows an added tag at once and keeps it until the server's value arrives", async () => {
    const { sent, settle, arrive, change, shown } = render(["a"]);
    await change(["a", "HR"]);
    expect(shown()).toEqual(["a", "hr"]);
    expect(sent()).toEqual([["a", "hr"]]);
    await settle(0);
    // Resolved, but the row has not synced yet: no gap.
    expect(shown()).toEqual(["a", "hr"]);
    arrive(["a", "hr"]);
    expect(shown()).toEqual(["a", "hr"]);
    // Nothing is pending any more, so another member's change shows.
    arrive(["a"]);
    expect(shown()).toEqual(["a"]);
  });

  it("builds a second quick add on the pending list and writes one at a time", async () => {
    const { sent, settle, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await change([...shown(), "y"]);
    expect(shown()).toEqual(["a", "x", "y"]);
    expect(sent()).toEqual([["a", "x"]]);
    await settle(0);
    expect(sent()).toEqual([
      ["a", "x"],
      ["a", "x", "y"],
    ]);
    // The first write's row arrives while the second is in flight, and again after it resolved.
    arrive(["a", "x"]);
    expect(shown()).toEqual(["a", "x", "y"]);
    await settle(1);
    expect(shown()).toEqual(["a", "x", "y"]);
    arrive(["a", "x", "y"]);
    expect(shown()).toEqual(["a", "x", "y"]);
  });

  it("removes a tag at once", async () => {
    const { sent, change, shown } = render(["a", "b"]);
    await change(["b"]);
    expect(shown()).toEqual(["b"]);
    expect(sent()).toEqual([["b"]]);
  });

  it("clears at once when the edits end where the server already is", async () => {
    const { settle, arrive, change, shown } = render(["a"]);
    await change([]);
    await change(["a"]);
    await settle(0);
    await settle(1);
    expect(shown()).toEqual(["a"]);
    // The server value never changed; a later change by someone else still shows.
    arrive(["z"]);
    expect(shown()).toEqual(["z"]);
  });

  it("rolls a refused write back to the server value", async () => {
    const { settle, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await settle(0, "reject");
    expect(shown()).toEqual(["a"]);
  });

  it("rolls back to the last confirmed list, not to the older prop", async () => {
    const { settle, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await change([...shown(), "y"]);
    await settle(0);
    await settle(1, "reject");
    expect(shown()).toEqual(["a", "x"]);
  });

  it("does not resend a refused tag with the write queued behind it", async () => {
    const { sent, settle, change, shown } = render(["a"]);
    await change(["a", "bad tag"]);
    await change([...shown(), "y"]);
    await settle(0, "reject");
    expect(sent()[1]).toEqual(["a", "y"]);
    expect(shown()).toEqual(["a", "y"]);
  });

  it("keeps another member's change visible while a write is in flight", async () => {
    const { settle, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    arrive(["a", "theirs"]);
    // Their tag stays, and the pending one is applied over it.
    expect(shown()).toEqual(["a", "theirs", "x"]);
    await settle(0);
    // Our write replaced the list, so this is what the server now holds.
    arrive(["a", "x"]);
    expect(shown()).toEqual(["a", "x"]);
    arrive(["a", "x", "theirs"]);
    expect(shown()).toEqual(["a", "x", "theirs"]);
  });

  it("starts over when the doc changes, while the old doc's writes still go out", async () => {
    const { sent, settle, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await change([...shown(), "y"]);
    arrive(["other"], "d2");
    expect(shown()).toEqual(["other"]);
    await settle(0);
    expect(sent()[1]).toEqual(["a", "x", "y"]);
    expect(shown()).toEqual(["other"]);
  });
});
