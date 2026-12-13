// @vitest-environment node
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { describe, expect, it } from "vitest";
import { exerciseDatabase, syntheticTitle } from "./exercise";

// Layer 1 acceptance: `@sqlite.org/sqlite-wasm` loads in Vitest's Node environment with FTS5 and
// `json_valid`, so Layer 2 can run the `ILocalStore` contract suite against `:memory:` in
// `bun run verify`. Layer 2 replaces this file with the real contract tests.
describe("@sqlite.org/sqlite-wasm in Node", () => {
  it("opens :memory: and runs the desktop v1 schema, FTS5 and json_valid", async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = new sqlite3.oo1.DB(":memory:", "c");
    try {
      const report = exerciseDatabase(db, { mode: "fresh", issueCount: 500 });
      expect(report.fts5).toBe(true);
      expect(report.userVersion).toBe(1);
      expect(report.issueCount).toBe(500);
      // `remove_diacritics 2`: the folded and the accented prefix find the same titles.
      expect(report.diacriticHits).toBeGreaterThan(0);
      expect(report.accentedHits).toBe(report.diacriticHits);
      expect(report.jsonCheckRejected).toBe(true);
      // `:memory:` keeps its journal in memory; the pragmas that apply to it read back.
      expect(report.pragmas.synchronous).toBe(2);
      expect(report.pragmas.autoVacuum).toBe(2);
    } finally {
      db.close();
    }
  });

  it("builds deterministic titles with diacritics", () => {
    expect(syntheticTitle(3)).toBe(syntheticTitle(3));
    expect(syntheticTitle(0)).toMatch(/[áéíóúüñÁÉÍÓÚÑÜç]/u);
  });
});
