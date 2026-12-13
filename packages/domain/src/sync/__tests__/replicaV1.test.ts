import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderReplicaV1Module } from "../generate-replica-sql";
import { REPLICA_V1_SQL } from "../replica-v1.generated";

const sqlPath = new URL("../replica-v1.sql", import.meta.url);
const generatedPath = new URL("../replica-v1.generated.ts", import.meta.url);

describe("replica-v1.sql", () => {
  it("is what the generated module exports, so desktop and web run the same DDL", () => {
    const sql = readFileSync(sqlPath, "utf8");
    expect(REPLICA_V1_SQL).toBe(sql);
    expect(readFileSync(generatedPath, "utf8")).toBe(renderReplicaV1Module(sql));
  });

  it("creates every v1 table", () => {
    for (const name of [
      "rows",
      "sync_cursors",
      "access_state",
      "outbox",
      "rejected_outbox",
      "pending_hydration",
      "child_heads",
      "issue_search",
      "issue_search_ids",
    ]) {
      expect(REPLICA_V1_SQL).toMatch(new RegExp(`CREATE (VIRTUAL )?TABLE ${name}\\b`));
    }
  });
});
