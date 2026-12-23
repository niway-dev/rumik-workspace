import type { PanelLine } from "./protocol";

const KEEP = 2;

/**
 * The last committed lines of the running session, for the panel. They live in memory only and
 * are dropped with the session: the transcript itself is the note's recording block.
 */
export class SegmentLines {
  private sessionId: string | null = null;
  private lines: PanelLine[] = [];

  record(
    segment: { sessionId: string; text: string; speaker: "me" | "them" | null },
    atMs: number | null,
  ): void {
    if (segment.sessionId !== this.sessionId) {
      this.sessionId = segment.sessionId;
      this.lines = [];
    }
    const text = segment.text.trim();
    if (text === "") return;
    this.lines = [...this.lines, { speaker: segment.speaker ?? "me", text, atMs }].slice(-KEEP);
  }

  /** The lines of `sessionId`; another session's are not shown. */
  of(sessionId: string | null): PanelLine[] {
    return sessionId !== null && sessionId === this.sessionId ? this.lines : [];
  }

  clear(): void {
    this.sessionId = null;
    this.lines = [];
  }
}
