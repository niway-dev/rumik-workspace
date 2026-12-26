/**
 * Where a doc can live, and what changing it means. Pure: no editor, no Convex, no I/O. Both apps
 * use `docScopeMove` to pick the mutation, and the Scope chip passes the same move to
 * `docScopeConfirmation` to decide whether to ask first, so the two can never disagree.
 */

import { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";

export type DocScopeKind = "workspace" | "team" | "private";

/** One destination in the Scope chip's menu. */
export type DocScopeOption = {
  /** `ws`, `team:<id>` or `user:<memberId>`. */
  scopeKey: string;
  label: string;
  kind: DocScopeKind;
  /** The team key (`DEV`), drawn as a two-letter mark. */
  teamKey?: string;
};

/**
 * What a scope change does on the server:
 * - `move`: `docs.moveDoc` between the workspace and a team;
 * - `publish`: `docs.publishDoc`, a private draft goes to the workspace or a team;
 * - `none`: nothing to do. Private is never a destination: a published doc does not go back to
 *   drafts (see the docs-bank decision).
 */
export type DocScopeMove = "none" | "move" | "publish";

export const isPrivateScope = (scopeKey: string): boolean => scopeKey.startsWith("user:");

export function docScopeMove(fromScopeKey: string, toScopeKey: string): DocScopeMove {
  if (fromScopeKey === toScopeKey) return "none";
  const from = isPrivateScope(fromScopeKey);
  const to = isPrivateScope(toScopeKey);
  // Drafts are never a destination: only `publishDoc` leaves them, and nothing goes back.
  if (to) return "none";
  if (from) return "publish";
  return "move";
}

/** The question asked before a move that changes who can read the doc; `null` when none is needed. */
export type DocScopeConfirmation = {
  title: string;
  description: string;
  action: string;
};

export function docScopeConfirmation(
  move: DocScopeMove,
  destinationLabel: string,
  copy: Localized<typeof DOCS_COPY.scope> = DOCS_COPY.scope,
): DocScopeConfirmation | null {
  if (move === "publish") {
    return {
      title: copy.publishTitle({ destination: destinationLabel }),
      description: copy.publishBody({ destination: destinationLabel }),
      action: copy.publish,
    };
  }
  return null;
}

export type DocScopeTeam = { id: string; key: string; name: string };

/**
 * The menu of the Scope chip: the workspace, then every team the member belongs to. Private is
 * never listed: a private doc is published from here, and a published doc is not made private.
 */
export function buildDocScopeOptions(input: {
  teams: readonly DocScopeTeam[];
  workspaceLabel?: string;
}): DocScopeOption[] {
  return [
    { scopeKey: "ws", label: input.workspaceLabel ?? DOCS_COPY.scope.workspace, kind: "workspace" },
    ...input.teams.map(
      (team): DocScopeOption => ({
        scopeKey: `team:${team.id}`,
        label: team.name,
        kind: "team",
        teamKey: team.key,
      }),
    ),
  ];
}
