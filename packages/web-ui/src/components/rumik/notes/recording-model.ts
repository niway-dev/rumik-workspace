// What a note's recordings are, read from the document: no React and no I/O.
import {
  recordingAttrs,
  RECORDING_BLOCK_NAME,
  type RecordingKind,
  type RecordingLine,
} from "@rumik/markdown";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/** A recording of the document and when each of its sessions started. */
export type NoteRecording = { recordingId: string; sessionStarts: number[] };

export type NoteContentSummary = {
  /** The note holds typed text or a transcript line. */
  hasText: boolean;
  recordings: NoteRecording[];
  /** The kind of the first recording; `null` without one. */
  kind: "voice" | "meeting" | null;
};

export function noteContentSummary(doc: ProseMirrorNode): NoteContentSummary {
  const recordings: NoteRecording[] = [];
  let hasText = false;
  let kind: NoteContentSummary["kind"] = null;
  doc.descendants((node) => {
    if (node.isText && node.text?.trim()) hasText = true;
    if (node.type.name !== RECORDING_BLOCK_NAME) return true;
    const attrs = recordingAttrs(node.attrs);
    kind ??= attrs.kind;
    if (attrs.lines.length > 0) hasText = true;
    recordings.push({
      recordingId: attrs.recordingId,
      sessionStarts: [...(attrs.startedAt === null ? [] : [attrs.startedAt]), ...attrs.resumedAt],
    });
    return false;
  });
  return { hasText, recordings, kind };
}

/**
 * Which recording each audio part of this device belongs to: the one whose session started last
 * before the part did. A part recorded before every session (a flat dictation from before
 * recordings were blocks) belongs to none and keeps the note's own player.
 */
export function assignAudioParts(
  recordings: readonly NoteRecording[],
  parts: readonly { audioId: string; createdAt: number | null }[],
): Map<string, string> {
  const sessions = recordings
    .flatMap(({ recordingId, sessionStarts }) =>
      sessionStarts.map((start) => ({ recordingId, start })),
    )
    .sort((a, b) => b.start - a.start);
  const assigned = new Map<string, string>();
  for (const part of parts) {
    if (part.createdAt === null) continue;
    const session = sessions.find((entry) => entry.start <= part.createdAt!);
    if (session !== undefined) assigned.set(part.audioId, session.recordingId);
  }
  return assigned;
}

/** `04:47`, or `75:03` past an hour: the clock of a running or recorded meeting. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/**
 * A whole transcript as text to paste elsewhere. A voice note is one person talking, so it is only
 * the words; a meeting says who spoke and when.
 */
export function transcriptText(
  kind: RecordingKind,
  lines: readonly RecordingLine[],
  nameOf: (speaker: string) => string,
): string {
  return lines
    .map(({ speaker, text, offsetMs }) =>
      kind === "voice" ? text : `[${formatClock(offsetMs)}] ${nameOf(speaker)}: ${text}`,
    )
    .join("\n");
}
