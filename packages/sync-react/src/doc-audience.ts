// "Who can see this" for one doc: the audience line the share popover shows. The scope and the
// team roster come from the replica (rosters live in `ws`); the grants come from the guarded
// `docGrants:listDocGrants` query, because grants sync only to the grantee's scope and the replica
// of a source-team member does not hold them. Offline, the scope part still renders and the line
// says the sharing list needs a connection.
import { useMemo } from "react";
import type { ILocalStore } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "./hooks";
import { ROSTER_TABLES, readRoster } from "./roster";
import type { Roster } from "./roster";

/** One live grant of the doc, as `docGrants:listDocGrants` returns it. */
export type DocGrantInput = { granteeTeamId: string; role: "view" | "edit"; archivedAt?: number };

export type DocAudienceKind = "workspace" | "team" | "private";

export type DocAudience =
  | { state: "syncing" }
  | {
      state: "ready";
      kind: DocAudienceKind;
      /** The full line, for example `Members of CORE (4) · admins can read · shared with WEB (view)`. */
      line: string;
      /** The line's parts, in order, for a UI that draws them apart. */
      parts: string[];
      /** The grants could not be read (offline or still loading): the line has the scope part only. */
      sharingUnavailable: boolean;
    };

type AudienceSnapshot =
  | { state: "syncing" }
  | { state: "ready"; roster: Roster; workspaceName: string };

const AUDIENCE_TABLES = [...ROSTER_TABLES, "workspaces"] as const;

async function readAudienceSnapshot(store: ILocalStore): Promise<AudienceSnapshot> {
  const roster = await readRoster(store);
  if (roster === null) return { state: "syncing" };
  const workspaces = await store.listRows("workspaces", { scopeKey: "ws" });
  const name = workspaces[0]?.data.name;
  return {
    state: "ready",
    roster,
    workspaceName: typeof name === "string" ? name : "the workspace",
  };
}

/**
 * Pure: the audience of a doc in `scopeKey` (`ws`, `team:<id>` or `user:<id>`). `grants` is
 * `undefined` when the sharing list could not be read; it only matters for a team doc.
 */
export function buildDocAudience(input: {
  scopeKey: string;
  roster: Roster;
  workspaceName: string;
  grants: readonly DocGrantInput[] | undefined;
}): Extract<DocAudience, { state: "ready" }> {
  const { scopeKey, roster, workspaceName, grants } = input;
  if (scopeKey === "ws") {
    const line = `Everyone in ${workspaceName}`;
    return { state: "ready", kind: "workspace", line, parts: [line], sharingUnavailable: false };
  }
  if (scopeKey.startsWith("team:")) {
    const teamId = scopeKey.slice("team:".length);
    const team = roster.teams.find((entry) => entry.id === teamId);
    const active = new Set(
      roster.members.filter((member) => member.status === "active").map((member) => member.id),
    );
    const count = roster.entries.filter(
      (entry) => entry.teamId === teamId && active.has(entry.memberId),
    ).length;
    const parts = [`Members of ${team?.key ?? "this team"} (${count})`, "admins can read"];
    const live = (grants ?? []).filter((grant) => grant.archivedAt === undefined);
    if (live.length > 0) {
      const lent = live.map((grant) => {
        const grantee = roster.teams.find((entry) => entry.id === grant.granteeTeamId);
        return `${grantee?.key ?? "a team"} (${grant.role})`;
      });
      parts.push(`shared with ${lent.join(", ")}`);
    }
    return {
      state: "ready",
      kind: "team",
      line: parts.join(" · "),
      parts,
      sharingUnavailable: grants === undefined,
    };
  }
  const line = "Only you";
  return { state: "ready", kind: "private", line, parts: [line], sharingUnavailable: false };
}

const SYNCING: DocAudience = { state: "syncing" };

/**
 * The audience of `doc`. `grants` is the result of `docGrants:listDocGrants` for the doc
 * (`undefined` offline or while loading): the hook never asks the server itself.
 */
export function useDocAudience(
  doc: { scopeKey: string },
  options: { grants: readonly DocGrantInput[] | undefined },
): DocAudience {
  const snapshot = useReplicaSnapshot("doc-audience", readAudienceSnapshot, AUDIENCE_TABLES);
  const { scopeKey } = doc;
  const { grants } = options;
  return useMemo<DocAudience>(
    () =>
      snapshot === undefined || snapshot.state !== "ready"
        ? SYNCING
        : buildDocAudience({
            scopeKey,
            roster: snapshot.roster,
            workspaceName: snapshot.workspaceName,
            grants,
          }),
    [snapshot, scopeKey, grants],
  );
}
