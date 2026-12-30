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

/**
 * Follows a check for updates the member asked for. `loading` stays until the next state replaces
 * it; an answer goes away by itself.
 */
export function toastUpdateCheck({
  tone,
  message,
}: {
  tone: "loading" | "success" | "info" | "error";
  message: string;
}): void {
  toast[tone](message, {
    id: UPDATE_TOAST_ID,
    // A toast shown again under its id keeps the options it is not given.
    duration: tone === "loading" ? Number.POSITIVE_INFINITY : 5000,
    closeButton: true,
    action: undefined,
  });
}
