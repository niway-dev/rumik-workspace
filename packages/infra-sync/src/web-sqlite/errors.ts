/** The file was written by a newer build (`PRAGMA user_version` is above this build's steps). */
export class NewerSchemaError extends Error {
  readonly userVersion: number;
  readonly supportedVersion: number;

  constructor(userVersion: number, supportedVersion: number) {
    super(
      `The replica is at schema version ${userVersion}; this build supports up to ${supportedVersion}`,
    );
    this.name = "NewerSchemaError";
    this.userVersion = userVersion;
    this.supportedVersion = supportedVersion;
  }
}

/** The file is not a readable SQLite database (`SQLITE_CORRUPT` or `SQLITE_NOTADB`). */
export class CorruptReplicaError extends Error {
  constructor(cause: unknown) {
    super("The replica file is corrupt", { cause });
    this.name = "CorruptReplicaError";
  }
}
