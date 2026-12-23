import {
  validateIntent,
  type IntentContext,
  type PanelIntent,
  type PanelReply,
  type RejectReason,
} from "./protocol";

/** What the main window can do for the panel; the bridge supplies the real ones. */
export type IntentHost = {
  context(): IntentContext;
  recordVoice(): Promise<void>;
  recordMeeting(): Promise<void>;
  continueSaved(): Promise<void>;
  openNote(noteId: string): void;
  openSettings(): void;
  quickNote(text: string): Promise<void>;
  /** Adds the line to the note of the running session, timed at `atMs` of its recorded clock. */
  addLine(text: string, atMs: number): Promise<void>;
};

const failed = (requestId: string, reason: RejectReason): PanelReply => ({
  requestId,
  ok: false,
  reason,
});

/**
 * Judges one intent against the world as it is now and, when it still holds, performs it. It
 * always answers: the panel keeps what the member typed until the answer says it was done.
 */
export async function handleIntent(intent: PanelIntent, host: IntentHost): Promise<PanelReply> {
  const verdict = validateIntent(intent, host.context());
  if (!verdict.ok) return failed(intent.requestId, verdict.reason);
  const { body } = intent;
  try {
    switch (body.type) {
      case "record-voice":
        await host.recordVoice();
        break;
      case "record-meeting":
        await host.recordMeeting();
        break;
      case "continue":
        await host.continueSaved();
        break;
      case "open-note":
        host.openNote(body.noteId);
        break;
      case "open-settings":
        host.openSettings();
        break;
      case "quick-note":
        await host.quickNote(body.text.trim());
        break;
      case "add-line":
        await host.addLine(body.text.trim(), body.atMs);
        break;
    }
  } catch {
    return failed(intent.requestId, "failed");
  }
  return { requestId: intent.requestId, ok: true };
}
