import { toast } from "sonner";

/** One toast for the update: a new state replaces the old one instead of stacking. */
const UPDATE_TOAST_ID = "app-update";

/** Says a new version of the app is ready, or could not be installed. Stays until it is answered. */
export function toastUpdate({
  message,
  failed = false,
  restartLabel,
  onRestart,
}: {
  message: string;
  failed?: boolean;
  restartLabel: string;
  onRestart(): void;
}): void {
  (failed ? toast.error : toast.info)(message, {
    id: UPDATE_TOAST_ID,
    duration: Number.POSITIVE_INFINITY,
    closeButton: true,
    action: { label: restartLabel, onClick: () => onRestart() },
  });
}
