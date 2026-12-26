import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

const none = () => () => {};

const FAILED = Symbol("failed");

/**
 * A live Convex query over the sync provider's own client (the one the engine syncs through), so a
 * doc screen needs no second provider. `value` is `undefined` while loading, with `"skip"`, or when
 * the query failed (`failed` then tells the two apart); a doc that does not exist is `null`, as the
 * server returns it.
 */
export function useLiveQueryState<Query extends FunctionReference<"query">>(
  ref: Query,
  args: FunctionArgs<Query> | "skip",
): { value: FunctionReturnType<Query> | undefined; failed: boolean } {
  const client = useConvexClient();
  // `api.docs.getDoc` is a new object on every access, and `args` a new object on every render:
  // the function's name and the args' content stand for them, or every render would resubscribe.
  const key = args === "skip" ? null : `${getFunctionName(ref)}|${JSON.stringify(args)}`;
  const watch = useMemo(
    () => (args === "skip" ? null : client.watchQuery(ref, args)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, key],
  );
  // Stable per watch: an inline subscribe would resubscribe on every render, and the client drops
  // a query's cached result when its last subscriber leaves, so the screen would flash to loading.
  const subscribe = useCallback(
    (notify: () => void) => (watch === null ? none() : watch.onUpdate(notify)),
    [watch],
  );
  // One subscription carries both answers: a refused read is a snapshot of its own.
  const getSnapshot = useCallback(() => {
    if (watch === null) return undefined;
    try {
      return watch.localQueryResult();
    } catch {
      return FAILED;
    }
  }, [watch]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  return snapshot === FAILED
    ? { value: undefined, failed: true }
    : { value: snapshot, failed: false };
}

/** `useLiveQueryState` for a screen that draws a refused read like one still loading. */
export function useLiveQuery<Query extends FunctionReference<"query">>(
  ref: Query,
  args: FunctionArgs<Query> | "skip",
): FunctionReturnType<Query> | undefined {
  return useLiveQueryState(ref, args).value;
}
