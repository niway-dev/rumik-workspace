import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SqliteReplicaCore } from "../sqlite-replica-core";
import { openMemoryDb } from "./memoryDb";

// AC4: the shared fixture (`@rumik/domain`) drives the real FTS5 index, not only the JS fold.
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../../domain/src/sync/__tests__/titleWords.fixture.json", import.meta.url),
    "utf8",
  ),
) as { inputs: string[]; expected: string[][] };

const issue = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev: 1,
  data: { id, title, ...extra },
});

async function open() {
  return SqliteReplicaCore.open(await openMemoryDb());
}

describe("title search over FTS5", () => {
  it("finds each fixture title by every word the shared fold produces", async () => {
    const store = await open();
    await store.applyBatch({
      upserts: fixture.inputs.map((title, index) => issue(`i${index}`, title)),
      deletes: [],
    });
    for (const [index, words] of fixture.expected.entries()) {
      for (const word of words) {
        const ids = (await store.searchIssues(word)).map((row) => row.id);
        expect(ids, `"${word}" finds "${fixture.inputs[index]}"`).toContain(`i${index}`);
      }
    }
    store.close();
  });

  it("folds accents on both sides: `cancion` and `canción` find the same issues", async () => {
    const store = await open();
    await store.applyBatch({
      upserts: [issue("a", "Canción nueva"), issue("b", "cancion vieja")],
      deletes: [],
    });
    const folded = (await store.searchIssues("cancion")).map((row) => row.id).sort();
    const accented = (await store.searchIssues("canción")).map((row) => row.id).sort();
    expect(folded).toEqual(["a", "b"]);
    expect(accented).toEqual(folded);
    store.close();
  });

  it("needs every query word to be a prefix of a title word", async () => {
    const store = await open();
    await store.applyBatch({
      upserts: [issue("a", "Fix login redirect"), issue("b", "Fix logout")],
      deletes: [],
    });
    expect((await store.searchIssues("fix log")).map((row) => row.id).sort()).toEqual(["a", "b"]);
    expect((await store.searchIssues("fix redi")).map((row) => row.id)).toEqual(["a"]);
    expect(await store.searchIssues("ogin")).toEqual([]);
    store.close();
  });

  it("keeps the index in step when a title changes and when an issue is deleted", async () => {
    const store = await open();
    await store.applyBatch({ upserts: [issue("a", "Alpha one")], deletes: [] });
    await store.applyBatch({ upserts: [issue("a", "Beta two")], deletes: [] });
    expect(await store.searchIssues("alpha")).toEqual([]);
    expect((await store.searchIssues("beta")).map((row) => row.id)).toEqual(["a"]);
    await store.applyBatch({ upserts: [], deletes: [{ table: "issues", id: "a" }] });
    expect(await store.searchIssues("beta")).toEqual([]);
    store.close();
  });

  it("does not break on FTS5 syntax in the query", async () => {
    const store = await open();
    await store.applyBatch({ upserts: [issue("a", 'Say "hi" now')], deletes: [] });
    expect(await store.searchIssues('"')).toEqual([]);
    expect(await store.searchIssues("AND OR NOT")).toEqual([]);
    expect((await store.searchIssues("say hi")).map((row) => row.id)).toEqual(["a"]);
    store.close();
  });
});

describe("identifier search over the replica rows", () => {
  const workspace = (issuePrefix: string) => ({
    table: "workspaces",
    id: "w1",
    scopeKey: "ws",
    rev: 1,
    data: { id: "w1", issuePrefix },
  });

  it("finds RMK-12 by its key in any case, and never an archived issue", async () => {
    const store = await open();
    await store.applyBatch({
      upserts: [
        workspace("RMK"),
        issue("a", "Alpha", { number: 12 }),
        issue("b", "Beta", { number: 120, archivedAt: 5 }),
      ],
      deletes: [],
    });
    for (const query of ["RMK-12", "rmk-12", "Rmk-1"]) {
      expect((await store.searchIssues(query)).map((row) => row.id)).toEqual(["a"]);
    }
    store.close();
  });

  it("does not treat the query as a LIKE pattern", async () => {
    const store = await open();
    await store.applyBatch({
      upserts: [workspace("RMK"), issue("a", "Alpha", { number: 12 })],
      deletes: [],
    });
    for (const query of ["RMK-%", "RMK-_", "RMK-1_", "rmk%12"]) {
      expect(await store.searchIssues(query), query).toEqual([]);
    }
    store.close();
  });

  it("follows a prefix change and ignores a number that is not a number", async () => {
    const store = await open();
    await store.applyBatch({
      upserts: [
        workspace("RMK"),
        issue("a", "Alpha", { number: 12 }),
        issue("b", "Beta", { number: "12" }),
      ],
      deletes: [],
    });
    expect((await store.searchIssues("rmk-12")).map((row) => row.id)).toEqual(["a"]);
    await store.applyBatch({ upserts: [workspace("ACME")], deletes: [] });
    expect(await store.searchIssues("rmk-12")).toEqual([]);
    expect((await store.searchIssues("acme-12")).map((row) => row.id)).toEqual(["a"]);
    store.close();
  });
});
