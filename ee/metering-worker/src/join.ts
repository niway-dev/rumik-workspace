import type { Attributed } from "./buckets";
import type { FunctionExecution, MeterTagEvent, NormalizedEvent } from "./wire";

export type BatchJoin = {
  /** Pairs found inside the batch. */
  attributed: Attributed[];
  /** Calls whose tag is not in this batch. */
  strayCalls: FunctionExecution[];
  /** Tags whose call is not in this batch. */
  strayTags: MeterTagEvent[];
  /** Repeated events for one request id: the first one wins, as in the M2 benchmark. */
  duplicates: number;
};

/**
 * Joins the events of ONE authenticated batch by `request_id`. The caller has already stamped every
 * event with the deployment the signature proved, so the request id alone is the key.
 */
export function joinBatch(events: readonly NormalizedEvent[]): BatchJoin {
  const calls = new Map<string, FunctionExecution>();
  const tags = new Map<string, MeterTagEvent>();
  let duplicates = 0;
  for (const event of events) {
    const bucket = event.kind === "function_execution" ? calls : tags;
    if (bucket.has(event.requestId)) duplicates += 1;
    else bucket.set(event.requestId, event as never);
  }

  const attributed: Attributed[] = [];
  const strayCalls: FunctionExecution[] = [];
  for (const [requestId, fe] of calls) {
    const tag = tags.get(requestId);
    if (tag === undefined) strayCalls.push(fe);
    else attributed.push({ fe, ws: tag.ws, act: tag.act, op: tag.op });
  }
  const strayTags = [...tags.values()].filter((tag) => !calls.has(tag.requestId));
  return { attributed, strayCalls, strayTags, duplicates };
}
