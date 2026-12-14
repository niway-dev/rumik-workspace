import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

const none = () => () => {};

/**
 * A live Convex query over the sync provider's own client (the one the engine syncs through), so a
 * doc screen needs no second provider. `undefined` while loading, with `"skip"`, or when the query
 * failed; a doc that does not exist is `null`, as the server returns it.
 */
export function useLiveQuery<Query extends FunctionReference<"query">>(
  ref: Query,
  args: FunctionArgs<Query> | "skip",
): FunctionReturnType<Query> | undefined {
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
  const getSnapshot = useCallback(() => {
    if (watch === null) return undefined;
    try {
      return watch.localQueryResult();
    } catch {
      return undefined;
    }
  }, [watch]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
