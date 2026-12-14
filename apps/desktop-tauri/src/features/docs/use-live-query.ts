import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useMemo, useSyncExternalStore } from "react";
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
  const key = args === "skip" ? null : JSON.stringify(args);
  // `key` stands for `args`: a new object with the same content must not resubscribe.
  const watch = useMemo(
    () => (args === "skip" ? null : client.watchQuery(ref, args)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, ref, key],
  );
  return useSyncExternalStore(
    (notify) => (watch === null ? none() : watch.onUpdate(notify)),
    () => {
      if (watch === null) return undefined;
      try {
        return watch.localQueryResult();
      } catch {
        return undefined;
      }
    },
  );
}
