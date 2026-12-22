import { describe, expect, it } from "vitest";
import { tablesChangedBy } from "../protocol";
import {
  lockNameOf,
  poolDirectoryOf,
  profileKeysOf,
  rpcChannelNameOf,
  userHashOf,
} from "../profile";

describe("profile keys", () => {
  it("hashes the deployment and the member into 24 hex characters, stable across calls", async () => {
    const hash = await userHashOf("https://a.convex.cloud", "user-1");
    expect(hash).toMatch(/^[0-9a-f]{24}$/);
    expect(await userHashOf("https://a.convex.cloud", "user-1")).toBe(hash);
    expect(await userHashOf("https://b.convex.cloud", "user-1")).not.toBe(hash);
    expect(await userHashOf("https://a.convex.cloud", "user-2")).not.toBe(hash);
  });

  it("names the lock, the channel and the pool folder from the same keys", async () => {
    const keys = await profileKeysOf({
      deploymentUrl: "https://a.convex.cloud",
      userId: "user-1",
      workspaceId: "ws-1",
    });
    expect(keys.profileKey).toBe(`${keys.userHash}_${keys.wsHash}`);
    expect(lockNameOf(keys.userHash, keys.wsHash)).toBe(`rumik-sqlite:${keys.profileKey}`);
    expect(rpcChannelNameOf(keys.profileKey)).toBe(`rumik-sqlite-rpc:${keys.profileKey}`);
    expect(poolDirectoryOf(keys.userHash, keys.wsHash)).toBe(
      `/rumik-replicas/${keys.userHash}/${keys.wsHash}`,
    );
  });
});

describe("tablesChangedBy", () => {
  it("is empty for reads", () => {
    expect(tablesChangedBy("listRows", ["issues"])).toEqual([]);
    expect(tablesChangedBy("getRow", ["issues", "1"])).toEqual([]);
  });

  it("names every table an applyBatch touches, once", () => {
    expect(
      tablesChangedBy("applyBatch", [
        {
          upserts: [
            { table: "issues", id: "1", scopeKey: "s", rev: 1, data: {} },
            { table: "issues", id: "2", scopeKey: "s", rev: 1, data: {} },
          ],
          deletes: [{ table: "labels", id: "3" }],
          childHeads: [{ rootId: "1", child: "body", headRev: 2, scopeKey: "s" }],
          hydrated: [{ rootKind: "issue", rootId: "1" }],
        },
      ]).toSorted(),
    ).toEqual(["$childHeads", "$hydration", "issues", "labels"]);
  });

  it("marks outbox and rejected moves, and any-table changes", () => {
    expect(tablesChangedBy("reject", [])).toEqual(["$outbox", "$rejected"]);
    expect(tablesChangedBy("dismissRejected", ["op"])).toEqual(["$rejected"]);
    expect(tablesChangedBy("purgeScope", ["s", 1])).toEqual(["*"]);
    expect(tablesChangedBy("enqueue", [{}, { table: "issues" }])).toEqual(["$outbox", "issues"]);
  });

  it("marks worker-only draft replacements as draft changes", () => {
    expect(tablesChangedBy("replaceOfflineDraft", [{}])).toEqual(["$offlineDrafts"]);
    expect(tablesChangedBy("replaceOfflineNoteDraft", [{}])).toEqual(["$offlineNoteDrafts"]);
  });

  it("reports cursors named by `cursors` as well as `cursor`", () => {
    expect(
      tablesChangedBy("applyBatch", [
        { upserts: [], deletes: [], cursors: [{ scopeKey: "s", seq: 1 }] },
      ]),
    ).toEqual(["$cursors"]);
  });

  it("reports a checked batch only when it committed", () => {
    const batch = {
      upserts: [{ table: "issues", id: "1", scopeKey: "s", rev: 1, data: {} }],
      deletes: [],
      cursors: [{ scopeKey: "s", seq: 1 }],
    };
    expect(tablesChangedBy("applyBatchChecked", [batch, "t"], { committed: false })).toEqual([]);
    expect(tablesChangedBy("applyBatchChecked", [batch, "t"])).toEqual([]);
    expect(
      tablesChangedBy("applyBatchChecked", [batch, "t"], { committed: true }).toSorted(),
    ).toEqual(["$cursors", "issues"]);
    expect(tablesChangedBy("getRows", [[{ table: "issues", id: "1" }]], { rows: [] })).toEqual([]);
  });
});
