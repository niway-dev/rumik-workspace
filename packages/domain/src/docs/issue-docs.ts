/** The most documents an issue links through `docIds`; the spec is separate. */
export const MAX_ISSUE_DOC_IDS = 20;

export type IssueDocsState = {
  specDocId?: string | null;
  docIds?: readonly string[];
};

export type IssueDocsPatch = {
  specDocId?: string | null;
  docIds?: string[];
};

function dedupeKeepOrder(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function limitReached(): RangeError {
  return new RangeError(`An issue links at most ${MAX_ISSUE_DOC_IDS} documents through docIds.`);
}

/**
 * The patch that adds `ids` to the issue: a deduplicated append that skips what is already on the
 * issue. With no document on the issue yet, the first id becomes the spec. `null` when nothing is
 * added.
 */
export function addIssueDocs(state: IssueDocsState, ids: readonly string[]): IssueDocsPatch | null {
  const spec = state.specDocId ?? null;
  const current = [...(state.docIds ?? [])];
  const attached = new Set<string>([...(spec === null ? [] : [spec]), ...current]);
  const added = dedupeKeepOrder(ids).filter((id) => !attached.has(id));
  if (added.length === 0) return null;
  if (spec === null && current.length === 0) {
    const [first, ...rest] = added as [string, ...string[]];
    if (rest.length > MAX_ISSUE_DOC_IDS) throw limitReached();
    return { specDocId: first, ...(rest.length === 0 ? {} : { docIds: rest }) };
  }
  const next = [...current, ...added];
  if (next.length > MAX_ISSUE_DOC_IDS) throw limitReached();
  return { docIds: next };
}

/**
 * The patch that makes `docId` the spec. A document leaving `docIds` and the old spec becoming an
 * attachment are sent together, so the server validates one consistent state. `null` when the
 * document already is the spec.
 */
export function useIssueDocAsSpec(state: IssueDocsState, docId: string): IssueDocsPatch | null {
  if (docId === "") return null;
  const spec = state.specDocId ?? null;
  if (docId === spec) return null;
  const current = [...(state.docIds ?? [])];
  const attached = current.includes(docId);
  const remaining = attached ? current.filter((id) => id !== docId) : current;
  const demoted = spec !== null && spec !== docId && !remaining.includes(spec) ? [spec] : [];
  const next = [...demoted, ...remaining];
  if (next.length > MAX_ISSUE_DOC_IDS) throw limitReached();
  const docIdsChanged = attached || demoted.length > 0;
  return {
    specDocId: docId,
    ...(docIdsChanged ? { docIds: next } : {}),
  };
}

/** The patch that unsets the spec without promoting another document. `null` when there is none. */
export function stopUsingIssueDocAsSpec(state: IssueDocsState): IssueDocsPatch | null {
  if ((state.specDocId ?? null) === null) return null;
  return { specDocId: null };
}

/**
 * The patch that removes one document from the issue. Removing the spec promotes nothing; removing
 * the last document in `docIds` sends `[]`, which clears the stored list. `null` when not attached.
 */
export function removeIssueDoc(state: IssueDocsState, docId: string): IssueDocsPatch | null {
  if (docId === "") return null;
  const spec = state.specDocId ?? null;
  if (docId === spec) return { specDocId: null };
  const current = state.docIds ?? [];
  if (!current.includes(docId)) return null;
  return { docIds: current.filter((id) => id !== docId) };
}
