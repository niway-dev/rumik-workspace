import { useCallback } from "react";
import {
  applyGettingStartedPatch,
  readGettingStarted,
  type GettingStarted,
  type GettingStartedPatch,
} from "@rumik/domain/onboarding";
import { newLogicalId } from "@rumik/domain/scope";
import { useReplicaSnapshot, useSyncEngine } from "./hooks";
import { readPrefsSnapshot } from "./member-prefs";

const UPDATE_PREFS_FN = "memberPrefs:updateMemberPrefs";
const TABLES = ["$access", "$cursors", "workspaces", "memberPrefs"] as const;

export type GettingStartedState =
  /** The `ws` and `user:` scopes are still downloading. */
  | { status: "loading" }
  /** The member never ran the first-run flow: there is no checklist to show. */
  | { status: "absent" }
  | { status: "ready"; progress: GettingStarted };

export type UseGettingStarted = {
  state: GettingStartedState;
  /**
   * Writes a patch through the sync engine: `done` and `skipped` add to the stored lists, the rest
   * overwrite. The replica shows the merged row at once, offline included.
   */
  update(patch: GettingStartedPatch): Promise<void>;
};

/** The member's Getting started progress, from their `memberPrefs` row in the `user:` scope. */
export function useGettingStarted(): UseGettingStarted {
  const { engine } = useSyncEngine();
  const snapshot = useReplicaSnapshot("gettingStarted", readPrefsSnapshot, TABLES);

  const update = useCallback(
    async (patch: GettingStartedPatch) => {
      if (snapshot === undefined || !snapshot.ready) {
        throw new Error("Your workspace is still loading. Try again in a moment.");
      }
      const { workspaceId, memberId, userScope, row } = snapshot;
      const operationId = newLogicalId();
      const current = readGettingStarted(row?.data.gettingStarted);
      // The server stamps its own clock on a first write; this one only fills the optimistic row.
      const merged = applyGettingStartedPatch(current, patch, Date.now());
      await engine.write({
        fn: UPDATE_PREFS_FN,
        args: { workspaceId, operationId, gettingStarted: patch },
        scopeKey: userScope,
        operationId,
        optimistic: {
          table: "memberPrefs",
          id: memberId,
          scopeKey: userScope,
          rev: row?.rev ?? 0,
          data: {
            ...(row?.data ?? { id: memberId, memberId, scopeKey: userScope, rev: 0 }),
            gettingStarted: merged,
          },
        },
      });
    },
    [engine, snapshot],
  );

  let state: GettingStartedState = { status: "loading" };
  if (snapshot?.ready) {
    const progress = readGettingStarted(snapshot.row?.data.gettingStarted);
    state = progress === null ? { status: "absent" } : { status: "ready", progress };
  }
  return { state, update };
}
