import type { DictationNoticeEntry } from "./dictation-controller";

/**
 * The text of a notice: the controller's own kinds that the app words itself are translated, the
 * Rust core's device, backlog, audio, gap and decode messages already carry the detail.
 */
export function noticeText(
  entry: DictationNoticeEntry,
  t: (key: "offNotice" | "nearLimit") => string,
): string {
  if (entry.kind === "off") return t("offNotice");
  if (entry.kind === "nearLimit") return t("nearLimit");
  return entry.message;
}
