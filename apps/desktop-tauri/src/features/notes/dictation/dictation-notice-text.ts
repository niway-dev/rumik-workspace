import type { DictationNoticeEntry } from "./dictation-controller";

/**
 * The text of a notice: the controller's own kinds and the automatic-stop kind are translated,
 * while the Rust core's device, backlog, audio, gap and decode messages already carry the detail.
 */
export function noticeText(
  entry: DictationNoticeEntry,
  t: (
    key:
      | "offNotice"
      | "nearLimit"
      | "autoStopped"
      | "pauseFailed"
      | "resumeFailed"
      | "stopFailed"
      | "noAnswer"
      | "muteFailed"
      | "keepFailed"
      | "continuationFull"
      | "nextNoteFailed"
      | "moveFailed",
    values?: { reason: string },
  ) => string,
): string {
  // The tray sends no message when a control got no answer in time.
  const reason = entry.message === "" ? t("noAnswer") : entry.message;
  if (entry.kind === "off") return t("offNotice");
  if (entry.step?.at === "full") return t("continuationFull");
  if (entry.step?.at === "start") return t("nextNoteFailed", { reason: entry.step.reason });
  if (entry.step?.at === "move") return t("moveFailed", { reason: entry.step.reason });
  if (entry.kind === "nearLimit") return t("nearLimit");
  if (entry.kind === "autoStopped") return t("autoStopped");
  if (entry.kind === "pauseFailed") return t("pauseFailed", { reason });
  if (entry.kind === "resumeFailed") return t("resumeFailed", { reason });
  if (entry.kind === "stopFailed") return t("stopFailed", { reason });
  if (entry.kind === "muteFailed") return t("muteFailed", { reason: entry.message });
  if (entry.kind === "keepFailed") return t("keepFailed", { reason: entry.message });
  return entry.message;
}
