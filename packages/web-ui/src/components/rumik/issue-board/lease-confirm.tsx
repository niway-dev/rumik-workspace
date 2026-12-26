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
import { useUiCopy } from "../../../lib/copy/context";
import { labelOf, type BoardMove } from "./board-model";

type Props = {
  /** The move waiting for an answer; `null` closes the dialog. */
  move: BoardMove | null;
  /** The member may force-release this lease, so the second choice is offered. */
  canRelease: boolean;
  busy: boolean;
  onMoveAnyway(): void;
  onReleaseAndMove(): void;
  onCancel(): void;
};

/** A leased card moves only after this answer: the agent's work is the thing at risk. */
export function LeaseConfirm({
  move,
  canRelease,
  busy,
  onMoveAnyway,
  onReleaseAndMove,
  onCancel,
}: Props) {
  const copy = useUiCopy().issues.board;
  const agent = move?.item.lease?.agentName ?? copy.anAgent;
  return (
    <AlertDialog open={move !== null} onOpenChange={(open) => (open ? undefined : onCancel())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {move === null ? "" : copy.leasedBy({ item: labelOf(move.item), agent })}
          </AlertDialogTitle>
          <AlertDialogDescription>{copy.leaseWarning({ agent })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>{copy.cancel}</AlertDialogCancel>
          {canRelease ? (
            <AlertDialogAction variant="outline" disabled={busy} onClick={onReleaseAndMove}>
              {copy.releaseAndMove}
            </AlertDialogAction>
          ) : null}
          <AlertDialogAction disabled={busy} onClick={onMoveAnyway}>
            {copy.moveAnyway}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
