import { toast } from "sonner";

/** How long an Archive or a Delete can be taken back from its toast. */
export const UNDO_TOAST_MS = 8000;

/** How long Take can be taken back from its toast. */
export const TAKE_UNDO_MS = 5000;

type TrashLink = {
  onOpenTrash?(): void;
  trashLabel?: string;
};

/** Says an item left its lists, with Undo and a way to the Trash screen. */
export function toastRemoved({
  message,
  onUndo,
  undoLabel = "Undo",
  onOpenTrash,
  trashLabel = "Open Trash",
}: TrashLink & { message: string; onUndo(): void; undoLabel?: string }): void {
  toast.success(message, {
    duration: UNDO_TOAST_MS,
    action: { label: undoLabel, onClick: () => onUndo() },
    ...(onOpenTrash === undefined
      ? {}
      : { cancel: { label: trashLabel, onClick: () => onOpenTrash() } }),
  });
}

/** Says an action happened, with Undo for a while: the neutral form of `toastRemoved`. */
export function toastWithUndo({
  message,
  onUndo,
  undoLabel = "Undo",
  duration = UNDO_TOAST_MS,
}: {
  message: string;
  onUndo(): void;
  undoLabel?: string;
  duration?: number;
}): string | number {
  return toast.success(message, {
    duration,
    action: { label: undoLabel, onClick: () => onUndo() },
  });
}

export function toastDone(message: string): void {
  toast.success(message);
}

export function toastFailed(message: string): void {
  toast.error(message);
}

/** An Undo that did not happen: it stays until it is read, and points to the Trash. */
export function toastUndoFailed({
  message,
  onOpenTrash,
  trashLabel = "Open Trash",
}: TrashLink & { message: string }): void {
  toast.error(message, {
    duration: Number.POSITIVE_INFINITY,
    closeButton: true,
    ...(onOpenTrash === undefined
      ? {}
      : { action: { label: trashLabel, onClick: () => onOpenTrash() } }),
  });
}
