import sqlite3InitModule from "@sqlite.org/sqlite-wasm";

let sqlite3: Awaited<ReturnType<typeof sqlite3InitModule>> | undefined;

/** The real `@sqlite.org/sqlite-wasm` module, loaded once per test file (Node, no browser). */
export async function loadSqlite() {
  sqlite3 ??= await sqlite3InitModule();
  return sqlite3;
}

/** A fresh `:memory:` database from the real WASM build. */
export async function openMemoryDb() {
  const { oo1 } = await loadSqlite();
  return new oo1.DB(":memory:", "c");
}
