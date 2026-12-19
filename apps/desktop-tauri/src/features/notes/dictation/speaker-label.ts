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
