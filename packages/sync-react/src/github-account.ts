import type { ILocalStore } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "./hooks";

/** The signed-in member's verified GitHub account, as the replica holds it. */
export type GitHubAccount = {
  /** The `ws` and `user:` scopes are downloaded: `login: null` means "not connected", not "not loaded". */
  ready: boolean;
  /** The GitHub login (without `@`), or `null` when the member has not connected one. */
  login: string | null;
};

export type GitHubAccountSnapshot = GitHubAccount;

const NOT_READY: GitHubAccountSnapshot = { ready: false, login: null };

const GITHUB_ACCOUNT_TABLES = ["$access", "$cursors", "externalIdentities"] as const;

/**
 * The member's own active GitHub identity. `externalIdentities` rides the `ws` scope, so every
 * client already holds the row: nothing is fetched. The member id comes from the `user:` scope,
 * the same way the preferences read it. A disconnected identity is archived, and archived rows
 * never count.
 */
export async function readGitHubAccountSnapshot(
  store: ILocalStore,
): Promise<GitHubAccountSnapshot> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return NOT_READY;
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  const isReady = (scope: string) => access.scopes.includes(scope) && cursors[scope] !== undefined;
  if (userScope === undefined || !isReady(userScope) || !isReady("ws")) return NOT_READY;
  const memberId = userScope.slice("user:".length);
  const rows = await store.listRows("externalIdentities", { scopeKey: "ws" });
  const mine = rows.find(
    (row) =>
      row.data.provider === "github" &&
      row.data.memberId === memberId &&
      row.data.archivedAt === undefined &&
      typeof row.data.login === "string" &&
      row.data.login !== "",
  );
  return { ready: true, login: mine === undefined ? null : String(mine.data.login) };
}

/** The member's synced GitHub login, for the preferences screens of the web and the desktop. */
export function useGitHubAccount(): GitHubAccount {
  const snapshot = useReplicaSnapshot(
    "githubAccount",
    readGitHubAccountSnapshot,
    GITHUB_ACCOUNT_TABLES,
  );
  return snapshot ?? NOT_READY;
}
