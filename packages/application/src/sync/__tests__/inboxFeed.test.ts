import { describe, expect, it } from "vitest";
import { SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import {
  ENTITY_TABLES,
  LEGACY_SYNCED_TABLES,
  SYNC_SCHEMA_TABLE,
  syncedTables,
} from "../entity-tables";
import { emptyPull, op, setup, warm } from "./helpers";

const sqlite3 = await sqlite3InitModule();

describe("notifications on the sync feed", () => {
  it("maps the notification kind to the notifications table and marks it newer than legacy", () => {
    expect(ENTITY_TABLES.notification).toBe("notifications");
    expect(syncedTables()).toContain("notifications");
    expect(LEGACY_SYNCED_TABLES).not.toContain("notifications");
  });

  it("backfills notifications once for a user scope that was warm before the build", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "user:M": 3 });
    transport.onPull = () => emptyPull(1, ["ws", "user:M"]);
    transport.onBootstrap = ({ scopeKey }) => ({
      startSeq: 50,
      rows:
        scopeKey === "user:M"
          ? [
              {
                table: "notifications",
                row: {
                  id: "n1",
                  scopeKey,
                  rev: 1,
                  recipientMemberId: "M",
                  kind: "assigned",
                  bucket: "waiting",
                },
              },
            ]
          : [],
      next: null,
    });
    await engine.syncOnce();
    expect(transport.bootstraps.map((call) => call.scopeKey).sort()).toEqual(["user:M", "ws"]);
    expect(await store.getRow("notifications", "n1")).toMatchObject({
      scopeKey: "user:M",
      rev: 1,
    });
    expect((await store.getRow(SYNC_SCHEMA_TABLE, "user:M"))?.data.tables).toEqual(syncedTables());
    // A second round does not bootstrap again.
    const before = transport.bootstraps.length;
    await engine.syncOnce();
    expect(transport.bootstraps).toHaveLength(before);
  });

  it("applies a notification create op on the SQLite replica", async () => {
    const store = SqliteReplicaCore.open(new sqlite3.oo1.DB(":memory:", "c"));
    const { transport, engine } = setup(1000, { store });
    await warm(store, 1, { "user:M": 4 });
    transport.onPull = () => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [
        {
          scopeKey: "user:M",
          hasMore: false,
          ops: [
            op({
              seq: 5,
              kind: "create",
              scopeKey: "user:M",
              rootKind: "notification",
              rootId: "n1",
              rootRev: 1,
              entityKind: "notification",
              entityId: "n1",
              patch: {
                id: "n1",
                scopeKey: "user:M",
                rev: 1,
                recipientMemberId: "M",
                kind: "assigned",
                bucket: "waiting",
                issueTitle: "Fix login",
              },
            }),
          ],
        },
      ],
    });
    await engine.syncOnce();
    expect(await store.getRow("notifications", "n1")).toMatchObject({
      scopeKey: "user:M",
      rev: 1,
      data: { issueTitle: "Fix login" },
    });
  });
});
