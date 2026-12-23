import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useOptimisticStatus } from "./use-optimistic-status";
import { useOptimisticTags } from "./use-optimistic-tags";

/** Writes the test settles by hand, in the order the hooks send them. */
function server() {
  const writes: { value: unknown; resolve(rev: number): void; reject(): void }[] = [];
  const write = (value: unknown) =>
    new Promise<number>((resolve, reject) => {
      writes.push({ value, resolve, reject: () => reject(new Error("refused")) });
    });
  const sent = () => writes.map((entry) => entry.value);
  /** The server saved the write as revision `rev`. */
  const saved = (index: number, rev: number) =>
    act(async () => {
      writes[index]!.resolve(rev);
    });
  const refused = (index: number) =>
    act(async () => {
      writes[index]!.reject();
    });
  return { write, sent, saved, refused };
}

/** The doc row starts at revision 1. */
function render(initial: string) {
  const { write, ...writes } = server();
  const hook = renderHook(
    (props: { docId: string; status: string; rev: number }) =>
      useOptimisticStatus(props.docId, props.status, props.rev, write),
    { initialProps: { docId: "d1", status: initial, rev: 1 } },
  );
  /** The doc row the screen holds. */
  const arrive = (status: string, rev: number, docId = "d1") =>
    hook.rerender({ docId, status, rev });
  const pick = (status: string) => act(async () => hook.result.current.change(status));
  const shown = () => hook.result.current.status;
  return { ...writes, arrive, pick, shown };
}

describe("useOptimisticStatus", () => {
  it("shows the pick at once and keeps it until the row reaches the write's revision", async () => {
    const { sent, saved, arrive, pick, shown } = render("draft");
    await pick("published");
    expect(shown()).toBe("published");
    expect(sent()).toEqual(["published"]);
    await saved(0, 2);
    expect(shown()).toBe("published");
    arrive("published", 2);
    expect(shown()).toBe("published");
    // Another member's change.
    arrive("deprecated", 3);
    expect(shown()).toBe("deprecated");
  });

  it("ends on the last pick and skips the ones it replaced while waiting", async () => {
    const { sent, saved, arrive, pick, shown } = render("draft");
    await pick("in_review");
    await pick("deprecated");
    await pick("published");
    expect(shown()).toBe("published");
    expect(sent()).toEqual(["in_review"]);
    await saved(0, 2);
    expect(sent()).toEqual(["in_review", "published"]);
    arrive("in_review", 2);
    expect(shown()).toBe("published");
    await saved(1, 3);
    arrive("published", 3);
    expect(shown()).toBe("published");
  });

  it("writes nothing more when the picks end on the one in flight", async () => {
    const { sent, saved, pick, shown } = render("draft");
    await pick("published");
    await pick("draft");
    await pick("published");
    await saved(0, 2);
    expect(sent()).toEqual(["published"]);
    expect(shown()).toBe("published");
  });

  it("writes a pick back to the old status made while the first is in flight", async () => {
    const { sent, saved, pick, shown } = render("draft");
    await pick("published");
    await pick("draft");
    expect(shown()).toBe("draft");
    await saved(0, 2);
    expect(sent()).toEqual(["published", "draft"]);
    expect(shown()).toBe("draft");
  });

  it("does not write the status it already shows", async () => {
    const { sent, pick } = render("draft");
    await pick("draft");
    expect(sent()).toEqual([]);
  });

  it("goes back to the server's status when the write is refused", async () => {
    const { refused, arrive, pick, shown } = render("draft");
    await pick("published");
    arrive("deprecated", 2);
    expect(shown()).toBe("published");
    await refused(0);
    expect(shown()).toBe("deprecated");
  });

  it("goes back to the last saved status when a later pick is refused", async () => {
    const { saved, refused, pick, shown } = render("draft");
    await pick("in_review");
    await pick("published");
    await saved(0, 2);
    await refused(1);
    expect(shown()).toBe("in_review");
  });

  it("still writes the newest pick after the one before it is refused", async () => {
    const { sent, refused, pick, shown } = render("draft");
    await pick("in_review");
    await pick("published");
    await refused(0);
    expect(sent()).toEqual(["in_review", "published"]);
    expect(shown()).toBe("published");
  });

  it("shows the other doc's status after a doc change", async () => {
    const { arrive, pick, shown } = render("draft");
    await pick("published");
    arrive("in_review", 1, "d2");
    expect(shown()).toBe("in_review");
  });
});

describe("status and tags changed together", () => {
  it("keeps both while the row catches up one write at a time", async () => {
    const { write, sent, saved } = server();
    const hook = renderHook(
      (row: { status: string; tags: string[]; rev: number }) => ({
        status: useOptimisticStatus("d1", row.status, row.rev, write),
        tags: useOptimisticTags("d1", row.tags, row.rev, write),
      }),
      { initialProps: { status: "draft", tags: ["a"], rev: 1 } },
    );
    const shown = () => [hook.result.current.status.status, hook.result.current.tags.tags];
    await act(async () => hook.result.current.status.change("published"));
    await act(async () => hook.result.current.tags.change(["a", "x"]));
    expect(sent()).toEqual(["published", ["a", "x"]]);
    await saved(0, 2);
    await saved(1, 3);
    hook.rerender({ status: "published", tags: ["a"], rev: 2 });
    expect(shown()).toEqual(["published", ["a", "x"]]);
    hook.rerender({ status: "published", tags: ["a", "x"], rev: 3 });
    expect(shown()).toEqual(["published", ["a", "x"]]);
  });
});
