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
      | "muteFailed"
      | "keepFailed",
    values?: { reason: string },
  ) => string,
): string {
  if (entry.kind === "off") return t("offNotice");
  if (entry.kind === "nearLimit") return t("nearLimit");
  if (entry.kind === "autoStopped") return t("autoStopped");
  if (entry.kind === "pauseFailed") return t("pauseFailed", { reason: entry.message });
  if (entry.kind === "resumeFailed") return t("resumeFailed", { reason: entry.message });
  if (entry.kind === "stopFailed") return t("stopFailed", { reason: entry.message });
  if (entry.kind === "muteFailed") return t("muteFailed", { reason: entry.message });
  if (entry.kind === "keepFailed") return t("keepFailed", { reason: entry.message });
  return entry.message;
}
