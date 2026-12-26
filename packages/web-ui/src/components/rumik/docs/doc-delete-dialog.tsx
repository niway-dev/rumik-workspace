import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../ui/alert-dialog";

export type DocDeleteDialogLabels = {
  title(docTitle: string): string;
  description: string;
  cancel: string;
  confirm: string;
};

const DEFAULT_LABELS: DocDeleteDialogLabels = {
  title: (docTitle) => `Move “${docTitle}” to Trash?`,
  description:
    "This doc is shared with other teams, and they lose access to it now. Restoring it does not bring the sharing back.",
  cancel: "Cancel",
  confirm: "Move to Trash",
};

/**
 * Asked only before deleting a doc that other teams can read: everything else a delete does can be
 * undone, but restoring does not bring the sharing back.
 */
export function DocDeleteDialog({
  open,
  title,
  onConfirm,
  onClose,
  labels = DEFAULT_LABELS,
}: {
  open: boolean;
  title: string;
  onConfirm(): void;
  onClose(): void;
  /** In the member's language; English without them. */
  labels?: DocDeleteDialogLabels;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title(title)}</AlertDialogTitle>
          <AlertDialogDescription>{labels.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>{labels.cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{labels.confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
