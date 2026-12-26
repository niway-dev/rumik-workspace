import type { LocalRow } from "@rumik/domain/repositories";
import type { IssueMoveTarget } from "@rumik/web-ui";

/**
 * Why Archive and Move are unavailable on an issue, or `null` when they are on. They are live
 * changes: they need the team, no Draft mode (a draft only holds edits and creates), and an issue
 * the server already knows.
 */
export function issueActionsDisabledReason(state: {
  readOnly: boolean;
  draftMode: boolean;
  unsynced: boolean;
  online?: boolean;
}): string | null {
  if (state.readOnly) return "You are not in this team.";
  if (state.draftMode) return "Archive and move are live changes. Turn off My drafts first.";
  if (state.unsynced) return "This issue is still syncing.";
  if (state.online === false) return "You're offline. Archive and move need a connection.";
  return null;
}

/**
 * Why Delete is unavailable on an issue, or `null` when it is on. Unlike Archive and Move it is on
 * offline: the delete waits in the outbox.
 */
export function issueDeleteDisabledReason(state: {
  readOnly: boolean;
  draftMode: boolean;
  unsynced: boolean;
}): string | null {
  if (state.readOnly) return "You are not in this team.";
  if (state.draftMode) return "Delete is not part of a draft. Turn off My drafts first.";
  if (state.unsynced) return "This issue is still syncing.";
  return null;
}

/**
 * Why Status, Priority, Assignee and Labels are unavailable on an issue, or `null` when they are
 * on. Unlike Archive and Move, property edits are allowed in Draft mode and offline; they need an
 * issue the server already knows and a team the member can write.
 */
export function issuePropertiesDisabledReason(state: {
  readOnly: boolean;
  draftCreate?: boolean;
  unsynced: boolean;
}): string | null {
  if (state.readOnly) return "You are not in this team.";
  if (state.draftCreate === true) {
    return "This card is only in your private draft. Publish the draft to edit it.";
  }
  if (state.unsynced) return "This issue is still syncing.";
  return null;
}

/** The teams an issue can move to: warm teams (the replica has them) other than its own, by key. */
export function moveTargetsOf(
  teams: readonly LocalRow[] | undefined,
  warmScopes: readonly string[] | undefined,
  ownTeamId: string,
): IssueMoveTarget[] {
  const warm = new Set(warmScopes ?? []);
  return (teams ?? [])
    .filter(
      (team) =>
        team.id !== ownTeamId && team.data.archivedAt === undefined && warm.has(`team:${team.id}`),
    )
    .map((team) => ({
      id: team.id,
      name: String(team.data.name ?? ""),
      key: String(team.data.key ?? ""),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}
