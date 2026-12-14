import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  REPLICA_VERSIONS,
  renderReplicaModule,
  renderReplicaV1Module,
} from "../generate-replica-sql";
import { REPLICA_V1_SQL } from "../replica-v1.generated";
import { REPLICA_V2_SQL } from "../replica-v2.generated";
import { REPLICA_V3_SQL } from "../replica-v3.generated";
import { REPLICA_V4_SQL } from "../replica-v4.generated";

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

describe("replica-v2.sql", () => {
  it("is what the generated module exports, so desktop and web run the same DDL", () => {
    const sql = readFileSync(new URL("../replica-v2.sql", import.meta.url), "utf8");
    expect(REPLICA_V2_SQL).toBe(sql);
    expect(readFileSync(new URL("../replica-v2.generated.ts", import.meta.url), "utf8")).toBe(
      renderReplicaModule(2, sql),
    );
  });

  it("only appends: it creates the doc search tables and touches no v1 table", () => {
    for (const name of ["doc_search", "doc_search_ids"]) {
      expect(REPLICA_V2_SQL).toMatch(new RegExp(`CREATE (VIRTUAL )?TABLE ${name}\\b`));
    }
    expect(REPLICA_V2_SQL).not.toMatch(
      /ALTER|DROP|DELETE|CREATE TABLE (rows|outbox|sync_cursors)\b/,
    );
  });

  it("has a generated module for every step the generator knows", () => {
    expect(REPLICA_VERSIONS).toEqual([1, 2, 3, 4]);
  });
});

describe("replica-v3.sql", () => {
  it("is what the generated module exports, so desktop and web run the same DDL", () => {
    const sql = readFileSync(new URL("../replica-v3.sql", import.meta.url), "utf8");
    expect(REPLICA_V3_SQL).toBe(sql);
    expect(readFileSync(new URL("../replica-v3.generated.ts", import.meta.url), "utf8")).toBe(
      renderReplicaModule(3, sql),
    );
  });

  it("only appends: it creates offline_doc_drafts and touches no earlier table", () => {
    expect(REPLICA_V3_SQL).toMatch(/CREATE TABLE offline_doc_drafts\b/);
    expect(REPLICA_V3_SQL).not.toMatch(
      /ALTER|DROP|DELETE|INSERT|CREATE (VIRTUAL )?TABLE (?!offline_doc_drafts)/,
    );
  });

  it("keeps the base and the draft as valid JSON", () => {
    expect(REPLICA_V3_SQL).toMatch(/CHECK \(json_valid\(base_content_json\)\)/);
    expect(REPLICA_V3_SQL).toMatch(/CHECK \(json_valid\(draft_content_json\)\)/);
  });
});

describe("replica-v4.sql", () => {
  it("is what the generated module exports, so desktop and web run the same DDL", () => {
    const sql = readFileSync(new URL("../replica-v4.sql", import.meta.url), "utf8");
    expect(REPLICA_V4_SQL).toBe(sql);
    expect(readFileSync(new URL("../replica-v4.generated.ts", import.meta.url), "utf8")).toBe(
      renderReplicaModule(4, sql),
    );
  });

  it("only appends: it creates mirror_manifest and its index and touches no earlier table", () => {
    expect(REPLICA_V4_SQL).toMatch(/CREATE TABLE mirror_manifest\b/);
    expect(REPLICA_V4_SQL).not.toMatch(/ALTER|DROP|DELETE|INSERT|VIRTUAL/);
    expect(REPLICA_V4_SQL.match(/CREATE TABLE/g)).toHaveLength(1);
  });

  it("keeps one file per doc and one doc per path, with the two hashes the mirror needs", () => {
    expect(REPLICA_V4_SQL).toMatch(/doc_id TEXT PRIMARY KEY/);
    expect(REPLICA_V4_SQL).toMatch(/rel_path TEXT NOT NULL UNIQUE/);
    expect(REPLICA_V4_SQL).toMatch(/synced_content_hash TEXT NOT NULL/);
    expect(REPLICA_V4_SQL).toMatch(/last_file_hash TEXT NOT NULL/);
  });
});
