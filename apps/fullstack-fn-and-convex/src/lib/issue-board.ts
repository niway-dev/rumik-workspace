import { DraftActionError, publishFailureCopy } from "@rumik/sync-react";
import { errorData, errorMessage } from "@/lib/convex-errors";

// The draft overlay is shared with the desktop: it lives in `@rumik/sync-react`.
export {
  buildBoard,
  draftSummary,
  isSelected,
  memberName,
  mergeOps,
  openTokenOf,
} from "@rumik/sync-react";
export type {
  BoardColumn,
  BoardInput,
  BoardItem,
  DraftOp,
  DraftPriority as Priority,
  IssueLike,
  LabelRow,
  MemberRow,
  StatusRow,
} from "@rumik/sync-react";

/** Toast text for a failed draft action: a `DraftActionError` carries its own reason, shown as is. */
export function draftErrorMessage(error: unknown): string {
  return error instanceof DraftActionError ? error.message : errorMessage(error);
}

/** Toast text for a failed publish: the shared copy over the error's parsed data. */
export function publishErrorMessage(error: unknown): string {
  return publishFailureCopy(errorData(error), draftErrorMessage(error));
}
