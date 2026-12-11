import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { useCallback, useRef } from "react";
import { newLogicalId } from "@rumik/domain/scope";
import { api } from "@rumik/convex-api/convex/_generated/api";

import type { DraftOp } from "@/lib/issue-board";

export type OpenDraft = {
  changeset: { changesetId: string; name: string; ops: DraftOp[] } | null;
  /** False until `listMyChangesets` answered: `ensure` before that could open a second draft. */
  ready: boolean;
  /** The id of the open draft, creating one when the member has none. Two quick calls create one. */
  ensure(): Promise<string>;
  publish(): Promise<unknown>;
  discard(): Promise<unknown>;
};

/** The member's open changeset with the greatest `updatedAt`, its ops, and the actions on it. */
export function useOpenDraft(workspaceId: string): OpenDraft {
  const list = useQuery(
    convexQuery(api.changesets.listMyChangesets, { workspaceId, status: "open" }),
  );
  const newest = (list.data ?? [])
    .filter((row) => row.status === "open")
    .reduce<(typeof list.data & {})[number] | null>(
      (best, row) => (best === null || row.updatedAt > best.updatedAt ? row : best),
      null,
    );
  const detail = useQuery(
    convexQuery(
      api.changesets.getChangeset,
      newest === null ? "skip" : { workspaceId, changesetId: newest.changesetId },
    ),
  );
  const create = useMutation(api.changesets.createChangeset);
  const publishMutation = useMutation(api.changesets.publishChangeset);
  const discardMutation = useMutation(api.changesets.discardChangeset);

  const latestId = useRef<string | null>(null);
  latestId.current = newest?.changesetId ?? null;
  const inFlight = useRef<Promise<string> | null>(null);
  // Set once a create resolves, until the list subscription shows it; cleared by publish and discard.
  const created = useRef<string | null>(null);
  const loaded = useRef(false);
  loaded.current = list.data !== undefined;

  const ensure = useCallback((): Promise<string> => {
    if (!loaded.current) {
      return Promise.reject(new Error("Your drafts are still loading. Try again in a moment."));
    }
    if (latestId.current !== null) return Promise.resolve(latestId.current);
    if (created.current !== null) return Promise.resolve(created.current);
    if (inFlight.current === null) {
      const changesetId = newLogicalId();
      const pending = create({
        workspaceId,
        operationId: newLogicalId(),
        changesetId,
        name: `Draft ${new Date().toLocaleDateString("en-CA")}`,
      })
        .then(() => {
          created.current = changesetId;
          return changesetId;
        })
        .finally(() => {
          inFlight.current = null;
        });
      inFlight.current = pending;
    }
    return inFlight.current;
  }, [create, workspaceId]);

  const changeset =
    newest === null
      ? null
      : {
          changesetId: newest.changesetId,
          name: newest.name,
          ops: (detail.data?.ops ?? []) as DraftOp[],
        };

  return {
    changeset,
    ready: list.data !== undefined,
    ensure,
    publish: () =>
      publishMutation({
        workspaceId,
        operationId: newLogicalId(),
        changesetId: newest?.changesetId ?? "",
      }).then((result) => {
        created.current = null;
        return result;
      }),
    discard: () =>
      discardMutation({
        workspaceId,
        operationId: newLogicalId(),
        changesetId: newest?.changesetId ?? "",
      }).then((result) => {
        created.current = null;
        return result;
      }),
  };
}
