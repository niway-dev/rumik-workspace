import { blocksOfDoc } from "@rumik/domain/docs";
import { blocksToMarkdown } from "@rumik/markdown";
import { OrphanedDraftsNotice } from "./orphaned-drafts-notice";
import { useUiCopy } from "../../../lib/copy/context";

export type OrphanedDocDraftRow = { docId: string; draftContent: unknown };

export type OrphanedDocDraftsProps = {
  drafts: readonly OrphanedDocDraftRow[] | undefined;
  onDiscard(docId: string): void;
  onExport?(draft: OrphanedDocDraftRow): void;
};

export function exportOrphanedDocDraft(draft: OrphanedDocDraftRow): void {
  const blob = new Blob([blocksToMarkdown(blocksOfDoc(draft.draftContent))], {
    type: "text/markdown",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${draft.docId}.md`;
  link.click();
  // WebView2 and WebKit start the download after the click returns: revoking at once aborts it.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function OrphanedDocDrafts({
  drafts,
  onDiscard,
  onExport = exportOrphanedDocDraft,
}: OrphanedDocDraftsProps) {
  const words = useUiCopy().docs.orphaned;
  if (drafts === undefined || drafts.length === 0) return null;
  return (
    <OrphanedDraftsNotice
      items={drafts.map((draft) => ({
        docId: draft.docId,
        label: words.docLabel({ id: draft.docId }),
      }))}
      onExport={(docId) => {
        const draft = drafts.find((entry) => entry.docId === docId);
        if (draft !== undefined) onExport(draft);
      }}
      onDiscard={onDiscard}
    />
  );
}
