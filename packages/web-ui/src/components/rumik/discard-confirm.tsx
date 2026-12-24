import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";

export type DiscardConfirmProps = {
  open: boolean;
  title: string;
  description: string;
  /** Keeps the dialog below open; also what Escape does. */
  keepLabel: string;
  discardLabel: string;
  onKeep(): void;
  onDiscard(): void;
};

/**
 * Asked when Escape, the X or a press outside would close a dialog and lose what is in it. Render
 * it inside that `Dialog`, so both know they are nested: Escape here answers only this question.
 */
export function DiscardConfirm({
  open,
  title,
  description,
  keepLabel,
  discardLabel,
  onKeep,
  onDiscard,
}: DiscardConfirmProps) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onKeep())}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>{keepLabel}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>
            {discardLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
