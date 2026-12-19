import { blocksToMarkdown, markdownToBlocks } from "@rumik/markdown";
import type { MarkdownCodec } from "@rumik/domain/docs";
import { commands } from "@/bindings";
import type { NoteAiRun } from "./note-ai-session";

/** The sandboxed, non-streaming CLI run of the Rust core (`ade_run_task`): no tools, 60 s, 256 KiB. */
export const runNoteAi: NoteAiRun = (prompt, task) => commands.adeRunTask(prompt, task);

/** Kills the CLI run in flight, if any (`ade_cancel`); a no-op when nothing runs. */
export const cancelNoteAi = (): Promise<void> => commands.adeCancel();

export const NOTE_AI_CODEC: MarkdownCodec = {
  toMarkdown: blocksToMarkdown,
  toBlocks: markdownToBlocks,
};
