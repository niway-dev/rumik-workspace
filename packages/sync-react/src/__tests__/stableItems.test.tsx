// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { buildBoard, type BoardInput, type BoardItem, type IssueLike } from "../draft-overlay";
import {
  reuseUnchangedItems,
  reuseUnchangedValues,
  useStableItems,
  useStableMap,
} from "../stable-items";

type Item = { id: string; [key: string]: unknown };
type Group = { label: string; items: Item[] };

const group = (label: string, ...items: Item[]): Group => ({ label, items });

/** Runs `previous`, then `next` against it: the item of `id` in each result. */
function passes(previous: Item, next: Item): [Item, Item] {
  const first = reuseUnchangedItems<Group>(new Map(), [group("g", previous)]);
  const second = reuseUnchangedItems(first.byId, [group("g", next)]);
  return [first.groups[0]!.items[0]!, second.groups[0]!.items[0]!];
}

describe("reuseUnchangedItems", () => {
  it("keeps the previous object of an equal item, and the group's other fields", () => {
    const item = () => ({
      id: "a",
      title: "A",
      labels: [{ name: "auth", color: "#fff" }],
      project: Object.assign(Object.create(null) as Record<string, unknown>, { name: "P" }),
      parent: null,
    });
    const [before, after] = passes(item(), item());
    expect(after).toBe(before);

    const groups = [group("g", item())];
    const result = reuseUnchangedItems(new Map([["a", before]]), groups);
    expect(result.groups[0]!.label).toBe("g");
    expect(result.groups[0]!.items[0]).toBe(before);
    // The input is not mutated.
    expect(groups[0]!.items[0]).not.toBe(before);
  });

  it.each([
    ["a key that is undefined on one side", { a: 1, b: undefined }, { a: 1, c: 2 }],
    ["an omitted key and an undefined one", { a: 1 }, { a: 1, b: undefined }],
    ["an undefined key and an omitted one", { a: 1, b: undefined }, { a: 1 }],
    ["two dates of the same instant", { at: new Date(1) }, { at: new Date(1) }],
    ["two functions of the same text", { run: () => 1 }, { run: () => 1 }],
    ["two maps of the same entries", { m: new Map([[1, 2]]) }, { m: new Map([[1, 2]]) }],
    ["a longer array", { list: [1] }, { list: [1, 2] }],
    ["an array and an object", { list: [] }, { list: {} }],
    ["null and an object", { v: null }, { v: {} }],
  ])("does not treat %s as equal", (_name, previous, next) => {
    const [before, after] = passes({ id: "x", ...previous }, { id: "x", ...next });
    expect(after).not.toBe(before);
  });

  it("never returns the other item of a duplicated id", () => {
    const draft = () => ({ id: "dup", title: "Drafted", draft: true });
    const live = () => ({ id: "dup", title: "Live", draft: false });
    const first = reuseUnchangedItems<Group>(new Map(), [group("g", draft(), live())]);
    const second = reuseUnchangedItems(first.byId, [group("g", draft(), live())]);
    expect(second.groups[0]!.items).toEqual([draft(), live()]);
  });

  it("drops a removed id from the map", () => {
    const first = reuseUnchangedItems<Group>(new Map(), [group("g", { id: "a" }, { id: "b" })]);
    const second = reuseUnchangedItems(first.byId, [group("g", { id: "b" })]);
    expect([...second.byId.keys()]).toEqual(["b"]);
  });

  it("keeps the neighbours of an item that moves to another group", () => {
    const item = (id: string, status: string) => ({ id, status });
    const first = reuseUnchangedItems<Group>(new Map(), [
      group("todo", item("a", "todo"), item("b", "todo")),
      group("done", item("c", "done")),
    ]);
    const second = reuseUnchangedItems(first.byId, [
      group("todo", item("b", "todo")),
      group("done", item("c", "done"), item("a", "done")),
    ]);
    expect(second.groups[0]!.items[0]).toBe(first.groups[0]!.items[1]);
    expect(second.groups[1]!.items[0]).toBe(first.groups[1]!.items[0]);
    expect(second.groups[1]!.items[1]).not.toBe(first.groups[0]!.items[0]);
  });
});

describe("reuseUnchangedValues", () => {
  it("returns the previous map when nothing changed, and keeps the unchanged values otherwise", () => {
    const previous = new Map([
      ["a", { name: "A" }],
      ["b", { name: "B" }],
    ]);
    expect(
      reuseUnchangedValues(
        previous,
        new Map([
          ["a", { name: "A" }],
          ["b", { name: "B" }],
        ]),
      ),
    ).toBe(previous);

    const changed = reuseUnchangedValues(
      previous,
      new Map([
        ["a", { name: "A" }],
        ["b", { name: "B2" }],
      ]),
    );
    expect(changed).not.toBe(previous);
    expect(changed.get("a")).toBe(previous.get("a"));
    expect(changed.get("b")).toEqual({ name: "B2" });

    const removed = reuseUnchangedValues(previous, new Map([["a", { name: "A" }]]));
    expect([...removed.keys()]).toEqual(["a"]);
  });
});

describe("the stable hooks", () => {
  it("keep identity against the last committed render", () => {
    const { result, rerender } = renderHook(({ groups }) => useStableItems(groups), {
      initialProps: { groups: [group("g", { id: "a", n: 1 }, { id: "b", n: 1 })] },
    });
    const [a, b] = result.current[0]!.items;
    rerender({ groups: [group("g", { id: "a", n: 1 }, { id: "b", n: 2 })] });
    expect(result.current[0]!.items[0]).toBe(a);
    expect(result.current[0]!.items[1]).not.toBe(b);
    const changed = result.current[0]!.items[1];
    rerender({ groups: [group("g", { id: "a", n: 1 }, { id: "b", n: 2 })] });
    expect(result.current[0]!.items[1]).toBe(changed);
  });

  it("keep a map while its values do not change", () => {
    const { result, rerender } = renderHook(({ map }) => useStableMap(map), {
      initialProps: { map: new Map([["a", { n: 1 }]]) },
    });
    const first = result.current;
    rerender({ map: new Map([["a", { n: 1 }]]) });
    expect(result.current).toBe(first);
    rerender({ map: new Map([["a", { n: 2 }]]) });
    expect(result.current.get("a")).toEqual({ n: 2 });
  });
});

// ---- through buildBoard ----------------------------------------------------------------------

const issue = (id: string, over: Partial<IssueLike> = {}): IssueLike => ({
  id,
  key: `RMK-${id}`,
  teamId: "t",
  title: `Issue ${id}`,
  statusId: "todo",
  priority: 0,
  labelIds: [],
  rev: 1,
  sortKey: id,
  ...over,
});

const input = (): BoardInput => ({
  teamId: "t",
  defaultStatusId: "todo",
  statuses: [
    { id: "todo", name: "Todo", category: "unstarted", position: 1 },
    { id: "done", name: "Done", category: "completed", position: 2 },
  ],
  issues: [
    issue("parent"),
    issue("child", { parentIssueId: "parent" }),
    issue("labelled", { labelIds: ["l1"] }),
    issue("assigned", { assigneeMemberId: "m1" }),
    issue("projected", { projectId: "p1" }),
    issue("plain"),
  ],
  labels: [{ id: "l1", name: "auth", color: "#111" }],
  members: [{ memberId: "m1", displayName: "Ada", status: "active" }],
  projects: [{ id: "p1", name: "Sync" }],
  ops: [],
});

/** The ids whose item object differs between the board of `input()` and the board of `next`. */
function changedBy(change: (base: BoardInput) => Partial<BoardInput>): string[] {
  const base = input();
  const first = reuseUnchangedItems<{ items: BoardItem[] }>(new Map(), buildBoard(base));
  const second = reuseUnchangedItems(first.byId, buildBoard({ ...base, ...change(base) }));
  return [...second.byId.values()]
    .filter((item) => first.byId.get(item.id) !== item)
    .map((item) => item.id)
    .sort();
}

const edit = (base: BoardInput, id: string, over: Partial<IssueLike>) => ({
  issues: base.issues.map((row) => (row.id === id ? { ...row, ...over } : row)),
});

describe("reuseUnchangedItems over buildBoard", () => {
  it("keeps every item of an identical rebuild", () => {
    expect(changedBy(() => ({}))).toEqual([]);
  });

  it("changes only the issue whose title changed", () => {
    expect(changedBy((base) => edit(base, "plain", { title: "Renamed" }))).toEqual(["plain"]);
  });

  it("changes a sub-issue and its parent when the sub-issue is done", () => {
    expect(changedBy((base) => edit(base, "child", { statusId: "done" }))).toEqual([
      "child",
      "parent",
    ]);
  });

  it("changes the parent and its sub-issues when the parent is renamed", () => {
    expect(changedBy((base) => edit(base, "parent", { title: "Renamed" }))).toEqual([
      "child",
      "parent",
    ]);
  });

  it.each([
    ["a label is renamed", { labels: [{ id: "l1", name: "login", color: "#111" }] }, "labelled"],
    ["a label changes colour", { labels: [{ id: "l1", name: "auth", color: "#222" }] }, "labelled"],
    [
      "a member is renamed",
      { members: [{ memberId: "m1", displayName: "Grace", status: "active" }] },
      "assigned",
    ],
    ["a project is renamed", { projects: [{ id: "p1", name: "Docs" }] }, "projected"],
  ])("changes only the items that show it when %s", (_name, over, id) => {
    expect(changedBy(() => over)).toEqual([id]);
  });

  it("changes every issue of a renamed status, and no other", () => {
    expect(
      changedBy((base) => ({
        ...edit(base, "plain", { statusId: "done" }),
        statuses: base.statuses.map((status) =>
          status.id === "done" ? { ...status, name: "Shipped" } : status,
        ),
      })),
    ).toEqual(["plain"]);
    expect(
      changedBy((base) => ({
        statuses: base.statuses.map((status) =>
          status.id === "todo" ? { ...status, name: "Next" } : status,
        ),
      })),
    ).toEqual(["assigned", "child", "labelled", "parent", "plain", "projected"]);
  });

  it("changes only the issue that got its number", () => {
    const base = input();
    const unsynced = { ...base, ...edit(base, "plain", { key: null, unsynced: true }) };
    const first = reuseUnchangedItems<{ items: BoardItem[] }>(new Map(), buildBoard(unsynced));
    const second = reuseUnchangedItems(first.byId, buildBoard(base));
    const changed = [...second.byId.values()].filter((item) => first.byId.get(item.id) !== item);
    expect(changed.map((item) => [item.id, item.issueKey])).toEqual([["plain", "RMK-plain"]]);
  });
});
