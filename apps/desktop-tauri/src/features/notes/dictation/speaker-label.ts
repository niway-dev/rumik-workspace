import type { Speaker } from "@/bindings";

/**
 * The words written in front of a meeting phrase. They are note content (a speaker label is data,
 * not interface copy), so they do not change with the app language.
 */
export const SPEAKER_LABELS: Readonly<Record<Speaker, string>> = {
  me: "Me",
  them: "Them",
};

/** `Me: text` for a meeting phrase; plain dictation (no speaker) is returned unchanged. */
export function labelPhrase(text: string, speaker: Speaker | null | undefined): string {
  const trimmed = text.trim();
  if (speaker === null || speaker === undefined || trimmed === "") return text;
  return `${SPEAKER_LABELS[speaker]}: ${trimmed}`;
}

/**
 * `[MM:SS]` elapsed since the meeting session started. Total minutes are not wrapped, so a
 * meeting past an hour reads `[75:03]`, and seconds are floored.
 */
export function formatMeetingTimestamp(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}]`;
}

/**
 * `[MM:SS] Me: text` / `[MM:SS] Them: text` for a meeting phrase. Plain dictation (no speaker) and
 * empty phrases are returned unchanged.
 */
export function meetingPhrase(
  text: string,
  speaker: Speaker | null | undefined,
  elapsedMs: number,
): string {
  const labelled = labelPhrase(text, speaker);
  if (speaker === null || speaker === undefined || labelled === text) return text;
  return `${formatMeetingTimestamp(elapsedMs)} ${labelled}`;
}
