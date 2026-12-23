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
      workspaceName: string;
      /** The doc's team, with its active member count; `null` for a workspace or Private doc. */
      team: { key: string; memberCount: number } | null;
      /** The teams the doc is lent to, with their role. The words come from `scopeCopy` in web-ui. */
      sharedWith: { teamKey: string; role: "view" | "edit" }[];
      /** The grants could not be read (offline or still loading): `sharedWith` is empty. */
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
  const base = { state: "ready" as const, workspaceName, sharingUnavailable: false };
  if (scopeKey === "ws") return { ...base, kind: "workspace", team: null, sharedWith: [] };
  if (scopeKey.startsWith("team:")) {
    const teamId = scopeKey.slice("team:".length);
    const team = roster.teams.find((entry) => entry.id === teamId);
    const active = new Set(
      roster.members.filter((member) => member.status === "active").map((member) => member.id),
    );
    const memberCount = roster.entries.filter(
      (entry) => entry.teamId === teamId && active.has(entry.memberId),
    ).length;
    const sharedWith = (grants ?? [])
      .filter((grant) => grant.archivedAt === undefined)
      .map((grant) => ({
        teamKey: roster.teams.find((entry) => entry.id === grant.granteeTeamId)?.key ?? "a team",
        role: grant.role,
      }));
    return {
      ...base,
      kind: "team",
      team: { key: team?.key ?? "this team", memberCount },
      sharedWith,
      sharingUnavailable: grants === undefined,
    };
  }
  return { ...base, kind: "private", team: null, sharedWith: [] };
}

const SYNCING: DocAudience = { state: "syncing" };

/** What `DocSharePopover`'s `audience` prop takes. */
export type DocAudienceCopy = { line: string; note?: string };

/**
 * Formats a `DocAudience` for `DocSharePopover`, keeping the offline note ("The sharing list needs
 * a connection.") in one place so web and desktop share the words.
 */
export function audienceCopy(
  audience: DocAudience,
  options: {
    online: boolean;
    describe: (ready: Extract<DocAudience, { state: "ready" }>) => { line: string };
  },
): DocAudienceCopy | null {
  if (audience.state !== "ready") return null;
  return {
    line: options.describe(audience).line,
    ...(!options.online && audience.sharingUnavailable && audience.kind === "team"
      ? { note: "The sharing list needs a connection." }
      : {}),
  };
}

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
