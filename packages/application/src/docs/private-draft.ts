// The private draft of a doc in publish mode: where the text a member types goes before anybody
// publishes it. The device store holds every change; the copy to the server (`changesets:saveDocDraft`)
// is timed here, because each copy adds the whole body to the member's sync feed.

/** The server draft a text comes from: the one a copy of it may replace. */
export type ServerDraftRef = { changesetId: string; savedAt: number };

export type DraftCopyDeps = {
  saveDocDraft(input: {
    changesetId: string;
    docId: string;
    baseRev: number;
    content: unknown;
    baseContent?: unknown;
    expectedSavedAt?: number;
  }): Promise<ServerDraftRef>;
  newId(): string;
  /**
   * True for a refusal that means the draft is no longer the one the text comes from: another
   * device saved it, or it was published or discarded.
   */
  isDraftGone(error: unknown): boolean;
};

/**
 * Writes `content` to the draft it comes from. When that draft moved on, the text is kept as a
 * second draft (`forked`): neither is ever written over the other.
 */
export async function copyDocDraft(
  deps: DraftCopyDeps,
  input: {
    docId: string;
    baseRev: number;
    content: unknown;
    baseContent?: unknown;
    from: ServerDraftRef | null;
  },
): Promise<{ ref: ServerDraftRef; forked: boolean }> {
  const { from, baseContent, ...body } = input;
  const save = (changesetId: string, expectedSavedAt?: number) =>
    deps.saveDocDraft({
      ...body,
      changesetId,
      ...(baseContent === undefined || baseContent === null ? {} : { baseContent }),
      ...(expectedSavedAt === undefined ? {} : { expectedSavedAt }),
    });
  if (from === null) return { ref: await save(deps.newId()), forked: false };
  try {
    return { ref: await save(from.changesetId, from.savedAt), forked: false };
  } catch (error) {
    if (!deps.isDraftGone(error)) throw error;
    return { ref: await save(deps.newId()), forked: true };
  }
}

/** A copy follows the last keystroke by this long. */
export const DRAFT_COPY_IDLE_MS = 30_000;
/** Two timed copies are never closer than this, however much is typed. */
export const DRAFT_COPY_GAP_MS = 60_000;

export type CopySchedule = {
  /** The text changed. */
  typed(): void;
  /** Copies now what was typed and not copied: blur, leaving the doc, a hidden page. */
  flush(): Promise<void>;
  /** Forgets what was typed: the draft is being discarded or published. */
  cancel(): void;
};

/** `run` copies the newest text; it handles its own failures. */
export function createCopySchedule(options: { run(): Promise<void> }): CopySchedule {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingSince: number | null = null;
  let lastRun = Number.NEGATIVE_INFINITY;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const run = async () => {
    clear();
    if (pendingSince === null) return;
    pendingSince = null;
    lastRun = Date.now();
    await options.run();
  };
  return {
    typed() {
      const now = Date.now();
      pendingSince ??= now;
      const due = Math.max(
        lastRun + DRAFT_COPY_GAP_MS,
        Math.min(now + DRAFT_COPY_IDLE_MS, pendingSince + DRAFT_COPY_GAP_MS),
      );
      clear();
      timer = setTimeout(() => void run(), Math.max(0, due - now));
    },
    flush: run,
    cancel() {
      clear();
      pendingSince = null;
    },
  };
}
