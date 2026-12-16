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
  const agent = move?.item.lease?.agentName ?? "an agent";
  return (
    <AlertDialog open={move !== null} onOpenChange={(open) => (open ? undefined : onCancel())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {move === null ? "" : `${labelOf(move.item)} is leased by ${agent}`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {agent} is working on this issue. Moving it changes its status under the agent.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus onClick={onCancel}>
            Cancel
          </AlertDialogCancel>
          {canRelease ? (
            <AlertDialogAction variant="outline" disabled={busy} onClick={onReleaseAndMove}>
              Release lease and move
            </AlertDialogAction>
          ) : null}
          <AlertDialogAction disabled={busy} onClick={onMoveAnyway}>
            Move anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
