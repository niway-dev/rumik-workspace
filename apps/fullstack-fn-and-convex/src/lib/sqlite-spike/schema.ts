// Layer 1 spike only. The replica v1 DDL is the one shared file the desktop and the web store
// run (`packages/domain/src/sync/replica-v1.sql`, loaded through `@rumik/domain/sync`).
export { REPLICA_V1_SQL } from "@rumik/domain/sync";

/** The durability pragmas of the spec (decision 2.3.6), minus `foreign_keys` (v1 has no FKs). */
export const DURABILITY_PRAGMAS = [
  "PRAGMA journal_mode = TRUNCATE",
  "PRAGMA synchronous = FULL",
  "PRAGMA auto_vacuum = INCREMENTAL",
] as const;
