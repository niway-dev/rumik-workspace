import { randomBytes } from "node:crypto";
import { lstatSync, renameSync, rmSync, writeFileSync } from "node:fs";

/**
 * Writes `content` to `path` with mode 0600 without ever opening `path` itself: a fresh file that
 * must not exist (`wx`) is created with the mode, then renamed over the target. A symlink at `path`
 * is replaced, not followed, and a file that other users could read never receives the secret.
 */
export function writePrivateFile(path: string, content: string): void {
  const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** True when `path` is itself a symbolic link (a link in a private folder's place is refused). */
export function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
