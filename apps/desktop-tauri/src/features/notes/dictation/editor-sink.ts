import { noteBodySize } from "@rumik/sync-react";
import type { DictationSink } from "./dictation-controller";

/** The part of the note editor's handle that dictation uses. */
export type DictationEditor = {
  appendParagraph(text: string): boolean;
  getContent(): unknown;
};

/** The sink of a note on screen: the editor behind `read()`, which may not be mounted yet. */
export function editorSink(read: () => DictationEditor | null | undefined): DictationSink {
  return {
    appendParagraph: (text) => read()?.appendParagraph(text) ?? false,
    bodyBytes: () => noteBodySize(read()?.getContent()).bodyBytes,
  };
}
