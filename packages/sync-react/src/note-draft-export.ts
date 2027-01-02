// docs/features/notes.md
import { blocksOfDoc } from "@rumik/domain/docs";
import type { OfflineNoteDraft } from "@rumik/domain/repositories";
import { blocksToMarkdown } from "@rumik/markdown";

export function noteDraftExport(draft: OfflineNoteDraft): {
  filename: string;
  mime: string;
  text: string;
} {
  return {
    filename: `${draft.noteId}.md`,
    mime: "text/markdown",
    text: blocksToMarkdown(blocksOfDoc(draft.draftContent)),
  };
}
