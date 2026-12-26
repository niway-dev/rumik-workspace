import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { pinIdOf, readPinsSnapshot, resolvePins } from "../index";

async function snapshotOf(
  pins: unknown,
  options: {
    views?: string[];
    scopes?: string[];
    viewData?: Record<string, Record<string, unknown>>;
  } = {},
) {
  const store = new MemoryLocalStore();
  const scopes = options.scopes ?? ["ws", "user:M", "team:T"];
  await store.setAccessState({ accessVersion: 1, scopes });
  await store.applyBatch({
    upserts: [
      { table: "memberPrefs", id: "M", scopeKey: "user:M", rev: 1, data: { id: "M", pins } },
      {
        table: "teams",
        id: "T",
        scopeKey: "ws",
        rev: 1,
        data: { id: "T", name: "Web", key: "WEB" },
      },
      {
        table: "teams",
        id: "U",
        scopeKey: "ws",
        rev: 1,
        data: { id: "U", name: "Ops", key: "OPS" },
      },
      ...(options.views ?? []).map((id) => ({
        table: "views",
        id,
        scopeKey: "user:M",
        rev: 1,
        data: { id, name: `View ${id}`, ...options.viewData?.[id] },
      })),
    ],
    deletes: [],
  });
  for (const scope of scopes) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
  }
  return readPinsSnapshot(store);
}

describe("home pins", () => {
  it("is undefined until the member's scope has a cursor", async () => {
    const store = new MemoryLocalStore();
    expect(await readPinsSnapshot(store)).toBeUndefined();
  });

  it("labels views, teams and presets in the order the member keeps them", async () => {
    const snapshot = await snapshotOf(
      [
        { kind: "view", id: "v1" },
        { kind: "team", teamId: "T" },
        { kind: "preset", id: "needs-attention", teamId: "T" },
        { kind: "preset", id: "my-active-work" },
      ],
      { views: ["v1"] },
    );
    expect(snapshot).toBeDefined();
    expect(resolvePins(snapshot!, false).map((pin) => [pin.id, pin.label])).toEqual([
      ["view:v1", "View v1"],
      ["team:T", "Web"],
      ["preset:needs-attention:T", "Web · Needs attention"],
      ["preset:my-active-work", "My active work"],
    ]);
    // A host in another language names the presets; views and teams keep their own names.
    const names = { "needs-attention": "Requieren atención", "my-active-work": "Mi trabajo" };
    expect(resolvePins(snapshot!, false, names).map((pin) => pin.label)).toEqual([
      "View v1",
      "Web",
      "Web · Requieren atención",
      "Mi trabajo",
    ]);
  });

  it("hides a pin whose view is gone or whose team scope is not warm, and keeps the others", async () => {
    const snapshot = await snapshotOf(
      [
        { kind: "view", id: "missing" },
        { kind: "team", teamId: "U" },
        { kind: "team", teamId: "T" },
      ],
      { views: [] },
    );
    expect(resolvePins(snapshot!, false).map((pin) => pin.id)).toEqual(["team:T"]);
    // An admin on the web reads any team without a warm scope.
    expect(resolvePins(snapshot!, true).map((pin) => pin.id)).toEqual(["team:U", "team:T"]);
  });

  it("says which teams a pin opens in: a shared view's team or the teams a private view names", async () => {
    const snapshot = await snapshotOf(
      [
        { kind: "view", id: "shared" },
        { kind: "view", id: "private" },
        { kind: "view", id: "everywhere" },
        { kind: "team", teamId: "T" },
        { kind: "preset", id: "my-active-work" },
      ],
      {
        views: ["shared", "private", "everywhere"],
        viewData: {
          shared: { teamId: "T" },
          private: { filters: { v: 1, teams: ["U", "T"] } },
        },
      },
    );
    expect(resolvePins(snapshot!, true).map((pin) => [pin.id, pin.teamIds])).toEqual([
      ["view:shared", ["T"]],
      ["view:private", ["U", "T"]],
      ["view:everywhere", []],
      ["team:T", ["T"]],
      ["preset:my-active-work", []],
    ]);
  });

  it("skips entries a newer build wrote that this build cannot parse", async () => {
    const snapshot = await snapshotOf([
      { kind: "mystery", id: "x" },
      { kind: "team", teamId: "T" },
    ]);
    expect(resolvePins(snapshot!, false).map((pin) => pin.id)).toEqual(["team:T"]);
  });

  it("gives equal refs the same id", () => {
    expect(pinIdOf({ kind: "preset", id: "today" })).toBe("preset:today");
    expect(pinIdOf({ kind: "view", id: "a" })).toBe(pinIdOf({ kind: "view", id: "a" }));
  });
});
