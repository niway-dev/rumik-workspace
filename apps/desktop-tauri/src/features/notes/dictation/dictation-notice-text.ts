import type { DictationNoticeEntry } from "./dictation-controller";

/**
 * The text of a notice: the controller's own kinds and the silence-guard kinds are translated,
 * while the Rust core's device, backlog, audio, gap and decode messages already carry the detail.
 */
export function noticeText(
  entry: DictationNoticeEntry,
  t: (
    key: "offNotice" | "nearLimit" | "silenceWarning" | "silenceCleared" | "autoStopped",
  ) => string,
): string {
  if (entry.kind === "off") return t("offNotice");
  if (entry.kind === "nearLimit") return t("nearLimit");
  if (entry.kind === "silenceWarning") return t("silenceWarning");
  if (entry.kind === "silenceCleared") return t("silenceCleared");
  if (entry.kind === "autoStopped") return t("autoStopped");
  return entry.message;
}
