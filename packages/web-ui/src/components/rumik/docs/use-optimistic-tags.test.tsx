import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useOptimisticTags } from "./use-optimistic-tags";

/** A write the test settles by hand, in the order the hook sends them. */
function server() {
  const writes: { tags: string[]; resolve(rev: number): void; reject(): void }[] = [];
  const write = (tags: string[]) =>
    new Promise<number>((resolve, reject) => {
      writes.push({ tags, resolve, reject: () => reject(new Error("refused")) });
    });
  return { writes, write };
}

/** The doc row starts at revision 1. */
function render(initial: string[], docId = "d1") {
  const { writes, write } = server();
  const hook = renderHook(
    (props: { docId: string; tags: string[]; rev: number }) =>
      useOptimisticTags(props.docId, props.tags, props.rev, write),
    { initialProps: { docId, tags: initial, rev: 1 } },
  );
  const sent = () => writes.map((entry) => entry.tags);
  /** The server saved the write as revision `rev`. */
  const saved = (index: number, rev: number) =>
    act(async () => {
      writes[index]!.resolve(rev);
    });
  const refused = (index: number) =>
    act(async () => {
      writes[index]!.reject();
    });
  /** The doc row the screen holds. */
  const arrive = (tags: string[], rev: number, id = docId) =>
    hook.rerender({ docId: id, tags, rev });
  const change = (tags: string[]) => act(async () => hook.result.current.change(tags));
  const shown = () => hook.result.current.tags;
  return { sent, saved, refused, arrive, change, shown };
}

describe("useOptimisticTags", () => {
  it("shows an added tag at once and keeps it until the row reaches the write's revision", async () => {
    const { sent, saved, arrive, change, shown } = render(["a"]);
    await change(["a", "HR"]);
    expect(shown()).toEqual(["a", "hr"]);
    expect(sent()).toEqual([["a", "hr"]]);
    await saved(0, 2);
    // Resolved, but the row has not synced yet: no gap.
    expect(shown()).toEqual(["a", "hr"]);
    arrive(["a", "hr"], 2);
    expect(shown()).toEqual(["a", "hr"]);
    // Nothing is pending any more, so another member's change shows.
    arrive(["a"], 3);
    expect(shown()).toEqual(["a"]);
  });

  it("builds a second quick add on the pending list and writes one at a time", async () => {
    const { sent, saved, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await change([...shown(), "y"]);
    expect(shown()).toEqual(["a", "x", "y"]);
    expect(sent()).toEqual([["a", "x"]]);
    await saved(0, 2);
    expect(sent()).toEqual([
      ["a", "x"],
      ["a", "x", "y"],
    ]);
    // The first write's row arrives while the second is in flight, and again after it resolved.
    arrive(["a", "x"], 2);
    expect(shown()).toEqual(["a", "x", "y"]);
    await saved(1, 3);
    expect(shown()).toEqual(["a", "x", "y"]);
    arrive(["a", "x", "y"], 3);
    expect(shown()).toEqual(["a", "x", "y"]);
  });

  it("removes a tag at once", async () => {
    const { sent, change, shown } = render(["a", "b"]);
    await change(["b"]);
    expect(shown()).toEqual(["b"]);
    expect(sent()).toEqual([["b"]]);
  });

  it("clears at once when the edits end where the server already is", async () => {
    const { saved, arrive, change, shown } = render(["a"]);
    await change([]);
    await change(["a"]);
    await saved(0, 2);
    await saved(1, 3);
    expect(shown()).toEqual(["a"]);
    arrive(["z"], 4);
    expect(shown()).toEqual(["z"]);
  });

  it("shows a revert made before the row caught up, and does not write the tag back", async () => {
    const { sent, saved, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await saved(0, 2);
    // Someone removed it (revision 3) and the row goes straight from 1 to 3.
    arrive(["a"], 3);
    expect(shown()).toEqual(["a"]);
    await change(["a", "y"]);
    expect(sent()[1]).toEqual(["a", "y"]);
  });

  it("keeps the tag when a change older than its write arrives first", async () => {
    const { saved, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    // Their change (revision 2) lands before ours (revision 3).
    arrive(["a", "theirs"], 2);
    expect(shown()).toEqual(["a", "theirs", "x"]);
    await saved(0, 3);
    expect(shown()).toEqual(["a", "x"]);
    arrive(["a", "x"], 3);
    expect(shown()).toEqual(["a", "x"]);
  });

  it("shows a change newer than its write as soon as the write resolves", async () => {
    const { saved, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    arrive(["a", "x", "theirs"], 3);
    await saved(0, 2);
    expect(shown()).toEqual(["a", "x", "theirs"]);
  });

  it("builds a queued write on a row that is ahead of the last write", async () => {
    const { sent, saved, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await change([...shown(), "y"]);
    arrive(["a", "x", "theirs"], 3);
    await saved(0, 2);
    expect(sent()[1]).toEqual(["a", "x", "theirs", "y"]);
  });

  it("rolls a refused write back to the server value", async () => {
    const { refused, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await refused(0);
    expect(shown()).toEqual(["a"]);
  });

  it("rolls back to the last confirmed list, not to the older row", async () => {
    const { saved, refused, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await change([...shown(), "y"]);
    await saved(0, 2);
    await refused(1);
    expect(shown()).toEqual(["a", "x"]);
  });

  it("does not resend a refused tag with the write queued behind it", async () => {
    const { sent, refused, change, shown } = render(["a"]);
    await change(["a", "bad tag"]);
    await change([...shown(), "y"]);
    await refused(0);
    expect(sent()[1]).toEqual(["a", "y"]);
    expect(shown()).toEqual(["a", "y"]);
  });

  it("keeps another member's change visible while a write is in flight", async () => {
    const { arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    arrive(["a", "theirs"], 2);
    // Their tag stays, and the pending one is applied over it.
    expect(shown()).toEqual(["a", "theirs", "x"]);
  });

  it("starts over when the doc changes, while the old doc's writes still go out", async () => {
    const { sent, saved, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await change([...shown(), "y"]);
    arrive(["other"], 1, "d2");
    expect(shown()).toEqual(["other"]);
    await saved(0, 2);
    expect(sent()[1]).toEqual(["a", "x", "y"]);
    expect(shown()).toEqual(["other"]);
  });

  it("shows the server's list when the member returns to a doc that moved on", async () => {
    const { saved, arrive, change, shown } = render(["a"]);
    await change(["a", "x"]);
    await saved(0, 2);
    arrive(["other"], 1, "d2");
    arrive(["a"], 3, "d1");
    expect(shown()).toEqual(["a"]);
  });
});
