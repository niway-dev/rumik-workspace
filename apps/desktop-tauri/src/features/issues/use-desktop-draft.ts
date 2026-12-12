import { useCallback, useMemo, useRef } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import {
  buildChangesetOpRow,
  buildChangesetRow,
  nextOpSeq,
  type ChangesetOpInput,
} from "@rumik/infra-sync";
import {
  openChangesetOf,
  useRejected,
  useReplicaRows,
  useReplicaScopes,
  useSyncEngine,
  type OpenChangeset,
} from "@rumik/sync-react";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

/** A refusal with its own reason, shown to the member as is (`errorMessage` hides plain errors). */
export class DraftActionError extends Error {}

export type DesktopDraft = {
  /** The member's `user:<memberId>` scope; `null` until the server has granted it. */
  userScope: string | null;
  /** The open changeset and its ops, from the replica; `null` when the member has none. */
  changeset: OpenChangeset | null;
  /** Queues a `create` op (the new-issue dialog's "Save to private draft"). */
  appendCreate(input: {
    operationId: string;
    issueId: string;
    teamId: string;
    patch: Record<string, unknown>;
  }): Promise<void>;
  /** Queues an `update` op on a live issue, with the `rev` the member edited from as `baseRev`. */
  appendUpdate(input: {
    issueId: string;
    teamId: string;
    baseRev: number;
    patch: Record<string, unknown>;
  }): Promise<void>;
  /** Live mutations: they need the server's re-check, so they are never queued. */
  publish(): Promise<unknown>;
  discard(): Promise<unknown>;
};

/**
 * The member's private draft on the desktop. Reads come from the replica (the `user:<memberId>`
 * scope is on disk); `appendCreate` and `appendUpdate` go through the outbox, with optimistic
 * changeset and op rows, so drafting works offline. The draft's first op queues a
 * `createChangeset` before its `appendChangesetOp`, and the outbox pushes them in order.
 */
export function useDesktopDraft(workspaceId: string | null): DesktopDraft {
  const { engine, store } = useSyncEngine();
  const client = useConvexClient();
  const scopes = useReplicaScopes();
  const userScope = scopes?.warm.find((scope) => scope.startsWith("user:")) ?? null;
  const changesets = useReplicaRows("changesets");
  const ops = useReplicaRows("changesetOps");
  const rejected = useRejected();

  const rejectedIds = useMemo(
    () => new Set(rejected.items.map((item) => item.operationId)),
    [rejected.items],
  );
  const changeset = useMemo(
    () =>
      userScope === null
        ? null
        : openChangesetOf(
            (changesets ?? []).filter((row) => row.scopeKey === userScope),
            (ops ?? []).filter((row) => row.scopeKey === userScope),
            rejectedIds,
          ),
    [userScope, changesets, ops, rejectedIds],
  );

  // Appends run one at a time: two quick ops must not both find "no open changeset" and queue two
  // `createChangeset`, nor compute the same `seq`.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const serial = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const next = chain.current.then(task, task);
    chain.current = next.catch(() => {});
    return next;
  }, []);

  const append = useCallback(
    (operationId: string, op: ChangesetOpInput) =>
      serial(async () => {
        if (workspaceId === null || userScope === null) {
          throw new Error("Private drafts need a synced workspace.");
        }
        // From the store, not the last render: the previous op of this queue is already in it.
        const [changesetRows, opRows, rejectedItems] = await Promise.all([
          store.listRows("changesets", { scopeKey: userScope }),
          store.listRows("changesetOps", { scopeKey: userScope }),
          store.listRejected(),
        ]);
        const dead = new Set(rejectedItems.map((item) => item.operationId));
        let target = openChangesetOf(changesetRows, opRows, dead)?.changesetId ?? null;
        if (target === null) {
          const createOperationId = newLogicalId();
          target = newLogicalId();
          const name = `Draft ${new Date().toLocaleDateString("en-CA")}`;
          await engine.write({
            fn: "changesets:createChangeset",
            args: { workspaceId, changesetId: target, name },
            scopeKey: userScope,
            operationId: createOperationId,
            optimistic: buildChangesetRow({
              changesetId: target,
              operationId: createOperationId,
              name,
              ownerMemberId: userScope.slice("user:".length),
              now: Date.now(),
            }),
          });
        }
        await engine.write({
          fn: "changesets:appendChangesetOp",
          args: { workspaceId, changesetId: target, op },
          scopeKey: userScope,
          operationId,
          optimistic: buildChangesetOpRow({
            operationId,
            changesetId: target,
            scopeKey: userScope,
            seq: nextOpSeq(opRows, target),
            op,
            now: Date.now(),
          }),
        });
      }),
    [engine, store, serial, userScope, workspaceId],
  );

  const act = (name: "publishChangeset" | "discardChangeset") => (): Promise<unknown> =>
    // Behind the appends in flight: the outbox check below must see an op that is still being
    // queued, or the publish would leave it out and send it to a closed changeset.
    serial(async () => {
      if (workspaceId === null || changeset === null) {
        throw new DraftActionError("There is no open draft.");
      }
      // A mutation sent while the socket is down is held by the client and fires on reconnect,
      // where it can race with the queued writes.
      if (!client.connectionState().isWebSocketConnected) {
        throw new DraftActionError("You're offline. Publish and Discard need a connection.");
      }
      // The server knows only what the outbox has pushed: publishing earlier would miss ops, or
      // name a changeset it has not created yet.
      if ((await store.listOutbox()).some((item) => item.scopeKey === userScope)) {
        throw new DraftActionError("Your draft is still syncing. Try again in a moment.");
      }
      const args = { workspaceId, operationId: newLogicalId(), changesetId: changeset.changesetId };
      const result =
        name === "publishChangeset"
          ? await client.mutation(api.changesets.publishChangeset, args)
          : await client.mutation(api.changesets.discardChangeset, args);
      // The changeset is closed on the server: pull it now, so a following edit does not append
      // to a draft this device still shows as open.
      await engine.syncOnce().catch(() => {});
      return result;
    });

  return {
    userScope,
    changeset,
    appendCreate: ({ operationId, issueId, teamId, patch }) =>
      append(operationId, {
        opType: "create",
        targetKind: "issue",
        targetId: issueId,
        targetScopeKey: `team:${teamId}`,
        patch,
      }),
    appendUpdate: ({ issueId, teamId, baseRev, patch }) =>
      append(newLogicalId(), {
        opType: "update",
        targetKind: "issue",
        targetId: issueId,
        targetScopeKey: `team:${teamId}`,
        baseRev,
        patch,
      }),
    publish: act("publishChangeset"),
    discard: act("discardChangeset"),
  };
}
