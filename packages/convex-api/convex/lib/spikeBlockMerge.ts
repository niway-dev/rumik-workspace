/**
 * Layer 7.0 spike only: a top-level-block three-way merge, index by index, enough to prove that the
 * result can be applied through `prosemirrorSync.transform` inside Convex. The production merge is
 * the deterministic LCS merge of Layer 7.3 (`@rumik/domain/docs`); do not grow this one.
 */
export type PmBlock = Record<string, unknown>;

export type SpikeMergeResult =
  | { status: "merged"; blocks: PmBlock[] }
  | { status: "conflict"; indexes: number[] };

const same = (a: PmBlock | undefined, b: PmBlock | undefined): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** `base` is the common ancestor, `incoming` the caller's edit, `current` what is live now. */
export function spikeMergeBlocks(
  base: PmBlock[],
  incoming: PmBlock[],
  current: PmBlock[],
): SpikeMergeResult {
  const length = Math.max(base.length, incoming.length, current.length);
  const out: PmBlock[] = [];
  const conflicts: number[] = [];
  for (let i = 0; i < length; i += 1) {
    const [b, inc, cur] = [base[i], incoming[i], current[i]];
    let pick: PmBlock | undefined;
    if (same(inc, cur)) pick = cur;
    else if (same(b, inc)) pick = cur;
    else if (same(b, cur)) pick = inc;
    else {
      conflicts.push(i);
      continue;
    }
    if (pick !== undefined) out.push(pick);
  }
  return conflicts.length > 0
    ? { status: "conflict", indexes: conflicts }
    : { status: "merged", blocks: out };
}
