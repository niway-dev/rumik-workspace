import { noteBodySize } from "@rumik/sync-react";
import type { DescriptionEditorHandle } from "@rumik/web-ui";
import type { DictationSink } from "./dictation-controller";

/** The part of the note editor's handle that dictation uses. */
export type DictationEditor = Pick<
  DescriptionEditorHandle,
  | "appendParagraph"
  | "appendParagraphParts"
  | "getContent"
  | "openRecordingSession"
  | "appendRecordingLine"
  | "updateRecordingBlock"
>;

/** The sink of a note on screen: the editor behind `read()`, which may not be mounted yet. */
export function editorSink(read: () => DictationEditor | null | undefined): DictationSink {
  return {
    appendParagraph: (text) => read()?.appendParagraph(text) ?? false,
    appendParagraphParts: (parts) => read()?.appendParagraphParts(parts) ?? false,
    bodyBytes: () => noteBodySize(read()?.getContent()).bodyBytes,
    openRecording: (session) => read()?.openRecordingSession(session) ?? false,
    appendRecordingLine: (line, session) =>
      read()?.appendRecordingLine(session.recordingId, line, session) ?? false,
    updateRecording: (recordingId, patch) =>
      read()?.updateRecordingBlock(recordingId, patch) ?? false,
  };
}
