import type { Database, PreparedStatement } from "@sqlite.org/sqlite-wasm";
import { DURABILITY_PRAGMAS, REPLICA_V1_SQL } from "./schema";

// Layer 1 spike only. The checks run twice: inside the Dedicated Worker on `opfs-sahpool`, and in
// Vitest's Node environment on `:memory:`. Layer 2 turns them into the real contract suite.

export type ExerciseMode = "fresh" | "reopen";
export type ExerciseRequest = ExerciseMode | "auto";

export type ExerciseReport = {
  mode: ExerciseMode;
  userVersion: number;
  /** What each pragma reads back after it is set (journal_mode is a name, the others numbers). */
  pragmas: { journalMode: string; synchronous: number; autoVacuum: number };
  schemaMs: number | null;
  issueCount: number;
  insertMs: number | null;
  /** Median of the prefix searches, in ms. */
  searchMs: number;
  /** Hits of the folded prefix query `cancion` (must find "Canción", proving remove_diacritics). */
  diacriticHits: number;
  /** Hits of the accented prefix query `canción` (must equal `diacriticHits`). */
  accentedHits: number;
  /** `json_valid` CHECK rejected a row whose data is not JSON. */
  jsonCheckRejected: boolean;
  fts5: boolean;
};

const WORDS = [
  "Canción",
  "Búsqueda",
  "Año",
  "Corazón",
  "Niño",
  "Rápido",
  "Café",
  "Éxito",
  "Über",
  "Façade",
  "naïve",
  "Müller",
  "Árbol",
  "Pingüino",
  "Sesión",
  "Configuración",
  "Índice",
  "Ñandú",
  "Edición",
  "Migración",
];

/** A title of 3 words with diacritics, deterministic in `index`. */
export function syntheticTitle(index: number): string {
  const pick = (offset: number) => WORDS[(index * 7 + offset * 3) % WORDS.length];
  return `${pick(0)} ${pick(1)} ${pick(2)} ${index}`;
}

function scalar(db: Database, sql: string): number {
  const value = db.selectValue(sql);
  return typeof value === "number" ? value : Number(value);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function searchHits(db: Database, word: string): number {
  // The same query shape as desktop `search_issues`: `title:"<word>"*`, a title-column prefix match.
  return db.selectValue(
    "SELECT count(*) FROM rows r WHERE r.tbl = 'issues' AND r.id IN (SELECT id FROM issue_search WHERE issue_search MATCH ?)",
    [`title:"${word}"*`],
  ) as number;
}

export function exerciseDatabase(
  db: Database,
  options: { mode: ExerciseRequest; issueCount: number },
): ExerciseReport {
  const { issueCount } = options;
  const fts5 = scalar(db, "SELECT sqlite_compileoption_used('ENABLE_FTS5')") === 1;

  // `auto_vacuum` only takes effect on a database that has no tables yet, so the pragmas come
  // first, as the spec orders them. This spike reads `user_version` first; the `refuseNewer` guard
  // that rejects a newer database is Layer 2's.
  const userVersionBefore = scalar(db, "PRAGMA user_version");
  const mode: ExerciseMode =
    options.mode === "auto" ? (userVersionBefore === 0 ? "fresh" : "reopen") : options.mode;
  for (const pragma of DURABILITY_PRAGMAS) db.exec(pragma);

  let schemaMs: number | null = null;
  let insertMs: number | null = null;
  if (mode === "fresh") {
    if (userVersionBefore !== 0)
      throw new Error(`fresh run on a database at v${userVersionBefore}`);
    const schemaStart = performance.now();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(REPLICA_V1_SQL);
      db.exec("PRAGMA user_version = 1");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    schemaMs = performance.now() - schemaStart;

    const insertStart = performance.now();
    db.exec("BEGIN IMMEDIATE");
    const statements: PreparedStatement[] = [];
    try {
      const insertRow = db.prepare(
        "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES (?, ?, ?, ?, ?)",
      );
      statements.push(insertRow);
      const insertId = db.prepare("INSERT INTO issue_search_ids (id) VALUES (?)");
      statements.push(insertId);
      const insertSearch = db.prepare(
        "INSERT INTO issue_search (rowid, id, scope_key, title, body) VALUES (?, ?, ?, ?, '')",
      );
      statements.push(insertSearch);
      for (let i = 0; i < issueCount; i += 1) {
        const id = `issue-${i}`;
        const title = syntheticTitle(i);
        const data = JSON.stringify({ title, archivedAt: null, updatedAt: 1_700_000_000_000 + i });
        insertRow.bind(["issues", id, "workspace:spike", 1, data]).stepReset();
        insertId.bind([id]).stepReset();
        insertSearch.bind([i + 1, id, "workspace:spike", title]).stepReset();
      }
      for (const statement of statements.splice(0)) statement.finalize();
      db.exec("COMMIT");
    } catch (error) {
      for (const statement of statements) statement.finalize();
      db.exec("ROLLBACK");
      throw error;
    }
    insertMs = performance.now() - insertStart;
  }

  let jsonCheckRejected = false;
  try {
    db.exec({
      sql: "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES ('issues', 'bad-json', 'workspace:spike', 1, ?)",
      bind: ["{not json"],
    });
  } catch (error) {
    // Only the CHECK constraint counts; a full disk or an I/O error must not pass as a rejection.
    jsonCheckRejected = /CHECK constraint failed/i.test(String(error));
    if (!jsonCheckRejected) throw error;
  }

  // Warm up once, then take the median of 9 runs of three representative prefix queries.
  searchHits(db, "cancion");
  const samples: number[] = [];
  for (let run = 0; run < 9; run += 1) {
    for (const word of ["cancion", "busq", "ñandu"]) {
      const start = performance.now();
      searchHits(db, word);
      samples.push(performance.now() - start);
    }
  }

  return {
    mode,
    userVersion: scalar(db, "PRAGMA user_version"),
    pragmas: {
      journalMode: String(db.selectValue("PRAGMA journal_mode")),
      synchronous: scalar(db, "PRAGMA synchronous"),
      autoVacuum: scalar(db, "PRAGMA auto_vacuum"),
    },
    schemaMs,
    issueCount: scalar(db, "SELECT count(*) FROM rows WHERE tbl = 'issues'"),
    insertMs,
    searchMs: median(samples),
    diacriticHits: searchHits(db, "cancion"),
    accentedHits: searchHits(db, "canción"),
    jsonCheckRejected,
    fts5,
  };
}
