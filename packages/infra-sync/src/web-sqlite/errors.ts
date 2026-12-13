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

/**
 * The leader this call was sent to is gone (its tab closed or crashed, or this tab stopped being a
 * follower). The call did not finish: the caller replays it, with the same `operationId`, on the
 * store that replaces the leader.
 */
export class LeaderChangedError extends Error {
  readonly code = "LEADER_CHANGED";

  constructor(message = "The leader tab changed before the call finished") {
    super(message);
    this.name = "LeaderChangedError";
  }
}

/** The worker that held the replica closed or was terminated before the call finished. */
export class WorkerClosedError extends Error {
  constructor(message = "The replica worker closed before the call finished") {
    super(message);
    this.name = "WorkerClosedError";
  }
}

/** This browser profile signed the member out: nothing of theirs may be read or written again. */
export class ReplicaRetiredError extends Error {
  constructor(message = "The replica was retired by a sign-out") {
    super(message);
    this.name = "ReplicaRetiredError";
  }
}
