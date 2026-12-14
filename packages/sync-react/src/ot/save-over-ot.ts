/**
 * A whole-body write that may meet a live OT session (Layer 7.4): the reconnect merge of 7.3 and a
 * resolved conflict both save over a revision. While editors are live the solo `saveBody` answers
 * `OT_ACTIVE`; the same content then goes to `mergeIncoming`, which three-way merges it into the
 * session on the server (a conflict there is a `CONFLICT` like any stale save, so the caller's
 * existing "lost, reconcile again" path handles it).
 */
export function isOtActive(error: unknown): boolean {
  const data = (error as { data?: { code?: string; reason?: string } } | null)?.data;
  return data?.code === "CONFLICT" && data.reason === "OT_ACTIVE";
}

export type SaveOverOtDeps = {
  save(input: { docId: string; baseRev: number; content: unknown }): Promise<{ rev: number }>;
  mergeIncoming(input: {
    baseBodyRev: number;
    content: unknown;
    baseContent?: unknown;
  }): Promise<unknown>;
};

/**
 * `rev` of the answer after a merge is the revision the content was based on: the merged text
 * reaches `bodies` when the session materializes, so the new revision is not known yet.
 */
export async function saveBodyOverOt(
  input: { docId: string; baseRev: number; content: unknown; baseContent?: unknown },
  deps: SaveOverOtDeps,
): Promise<{ rev: number }> {
  try {
    return await deps.save(input);
  } catch (error) {
    if (!isOtActive(error)) throw error;
    await deps.mergeIncoming({
      baseBodyRev: input.baseRev,
      content: input.content,
      ...(input.baseContent === undefined ? {} : { baseContent: input.baseContent }),
    });
    return { rev: input.baseRev };
  }
}
