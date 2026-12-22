import {
  applyProposal,
  blockText,
  diffLines,
  isSelectableBlock,
  noteBlocks,
  NoteAiRejectedError,
  pickBlocks,
  proposeNoteAi,
  type Block,
  type DiffLine,
  type MarkdownCodec,
  type NoteAiProposal,
  type NoteAiTask,
} from "@rumik/domain/docs";

/** Leaves room under the 512 KiB prompt cap of the Rust core for the instructions around the note. */
export const MAX_NOTE_PROMPT_BYTES = 400 * 1024;

/** What a streaming runner may use: cancel the request and report the text received so far. */
export type NoteAiRunOptions = {
  signal?: AbortSignal;
  onDelta?: (accumulated: string) => void;
};

export type NoteAiRun = (
  prompt: string,
  task: "noteFormalize" | "askAi",
  options?: NoteAiRunOptions,
) => Promise<string>;

export type NoteAiEditor = {
  getContent(): unknown;
  replaceContent(content: unknown): boolean;
};

export type NoteAiResult = {
  task: NoteAiTask;
  proposal: NoteAiProposal<NoteAiTask>;
  /** The blocks the prompt was built from, and which of them it covered. */
  snapshot: Block[];
  targets: number[];
  /** The Markdown of the covered blocks, the "before" side of the compare. */
  before: string;
};

export type NoteAiState =
  | { phase: "idle" }
  | { phase: "running"; task: NoteAiTask }
  | { phase: "result"; result: NoteAiResult }
  | { phase: "error"; message: string };

/** A selectable row of the note: its index among the top-level blocks and a one-line preview. */
export type NoteBlockRow = { index: number; preview: string };

export function blockRows(content: unknown): NoteBlockRow[] {
  return noteBlocks(content).flatMap((block, index) =>
    isSelectableBlock(block) ? [{ index, preview: blockText(block).slice(0, 120) }] : [],
  );
}

/** The indexes a run covers: the selection, or every selectable block when nothing is selected. */
export function targetIndexes(blocks: Block[], selected: ReadonlySet<number>): number[] {
  const chosen = [...selected].filter((index) => index >= 0 && index < blocks.length);
  if (chosen.length > 0) return chosen.sort((a, b) => a - b);
  return blocks.flatMap((block, index) => (isSelectableBlock(block) ? [index] : []));
}

const sameBlocks = (a: Block[], b: Block[]): boolean =>
  a.length === b.length &&
  a.every((block, index) => JSON.stringify(block) === JSON.stringify(b[index]));

/**
 * Runs one request against the covered blocks of the note as it is now. Pure of React and of Tauri:
 * the caller gives the runner and the codec, which makes the stale-answer and size rules testable.
 * Throws {@link NoteAiRejectedError} with a message the member can read.
 */
export async function runNoteAiRequest(input: {
  task: NoteAiTask;
  question?: string;
  content: unknown;
  selected: ReadonlySet<number>;
  run: NoteAiRun;
  codec: MarkdownCodec;
  signal?: AbortSignal;
  onDelta?: (accumulated: string) => void;
}): Promise<NoteAiResult> {
  const snapshot = noteBlocks(input.content);
  const targets = targetIndexes(snapshot, input.selected);
  const before = input.codec.toMarkdown(pickBlocks(snapshot, targets));
  if (new TextEncoder().encode(before).length > MAX_NOTE_PROMPT_BYTES) {
    throw new NoteAiRejectedError(
      "The selection is too large for one request. Select fewer blocks.",
    );
  }
  const proposal = await proposeNoteAi(
    {
      task: input.task,
      text: before,
      ...(input.question === undefined ? {} : { question: input.question }),
    },
    (prompt) =>
      input.run(prompt, input.task === "askAi" ? "askAi" : "noteFormalize", {
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...(input.onDelta === undefined ? {} : { onDelta: input.onDelta }),
      }),
    input.codec,
    input.signal === undefined ? undefined : { signal: input.signal },
  );
  return { task: input.task, proposal, snapshot, targets, before };
}

/** What Apply would leave in the note, and the compare of the covered text against the proposal. */
export function previewOf(result: NoteAiResult): { lines: DiffLine[]; mode: "replace" | "after" } {
  // A recording is never rewritten: what is made from it goes after it.
  const coversRecording = pickBlocks(result.snapshot, result.targets).some(
    (block) => block.type === "recordingBlock",
  );
  const mode = result.task === "askAi" || coversRecording ? "after" : "replace";
  const lines =
    mode === "replace"
      ? diffLines(result.before, result.proposal.markdown)
      : [
          ...result.before.split("\n").map((text): DiffLine => ({ kind: "same", text })),
          ...result.proposal.markdown.split("\n").map((text): DiffLine => ({ kind: "add", text })),
        ];
  return { lines, mode };
}

export type ApplyOutcome = { ok: true } | { ok: false; reason: "changed" | "refused" };

/**
 * Writes a proposal into the note. It refuses when the covered blocks are no longer what the
 * prompt was built from (typed or dictated into meanwhile), so a stale proposal never overwrites
 * newer text; the member retries on the current text. Summary replaces the covered blocks; an
 * Ask-AI answer, or a summary of blocks that hold a recording, goes right after them.
 */
export function applyResult(result: NoteAiResult, editor: NoteAiEditor): ApplyOutcome {
  const current = noteBlocks(editor.getContent());
  if (
    !sameBlocks(pickBlocks(current, result.targets), pickBlocks(result.snapshot, result.targets))
  ) {
    return { ok: false, reason: "changed" };
  }
  const { mode } = previewOf(result);
  const next = applyProposal(current, result.targets, result.proposal.blocks, mode);
  return editor.replaceContent({ type: "doc", content: next })
    ? { ok: true }
    : { ok: false, reason: "refused" };
}
