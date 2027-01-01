import { suggestUsername } from "@rumik/domain/people";
import type { ILocalStore } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "./hooks";
import { readRoster, ROSTER_TABLES } from "./roster";

export type MyUsername = {
  // Keep `ready` in front of `username: null`: docs/features/workspace-and-teams.md
  ready: boolean;
  username: string | null;
  suggested: string;
};

const NOT_READY: MyUsername = { ready: false, username: null, suggested: "" };

export async function readMyUsername(store: ILocalStore): Promise<MyUsername> {
  const roster = await readRoster(store);
  const me = roster?.members.find((member) => member.id === roster.viewerId);
  if (me === undefined) return NOT_READY;
  return { ready: true, username: me.username, suggested: suggestUsername(me.displayName) };
}

export function useMyUsername(): MyUsername {
  return useReplicaSnapshot("myUsername", readMyUsername, ROSTER_TABLES) ?? NOT_READY;
}
