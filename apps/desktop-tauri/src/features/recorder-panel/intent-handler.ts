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

/** How many answered intents are remembered; a retry follows its first try closely. */
const REMEMBERED = 32;

const STARTS: ReadonlySet<PanelIntent["body"]["type"]> = new Set([
  "record-voice",
  "record-meeting",
  "continue",
]);

/**
 * Keeps a second try from doing a thing twice. The panel stops waiting after a few seconds, while
 * the first try may still be running or may have been done.
 *
 * - A typed text sent again keeps its request id and gets the first try's answer. A failed try is
 *   forgotten, so its retry really runs.
 * - A press that starts a recording is a new request every time. It joins the same start only
 *   while that one is still running, before there is a session for `validateIntent` to see.
 */
export class IntentRunner {
  private readonly tries = new Map<string, Promise<PanelReply>>();
  private starting: { key: string; answer: Promise<PanelReply> } | null = null;

  run(intent: PanelIntent, host: IntentHost): Promise<PanelReply> {
    const { requestId } = intent;
    const earlier = this.tries.get(requestId);
    if (earlier !== undefined) return earlier;
    if (STARTS.has(intent.body.type)) return this.start(intent, host);
    const answer = handleIntent(intent, host).then((reply) => {
      if (!reply.ok) this.tries.delete(requestId);
      return reply;
    });
    this.tries.set(requestId, answer);
    for (const oldest of this.tries.keys()) {
      if (this.tries.size <= REMEMBERED) break;
      this.tries.delete(oldest);
    }
    return answer;
  }

  private start(intent: PanelIntent, host: IntentHost): Promise<PanelReply> {
    const { requestId } = intent;
    const key = JSON.stringify([intent.profileKey, intent.body]);
    if (this.starting !== null) {
      return this.starting.key === key
        ? this.starting.answer.then((reply) => ({ ...reply, requestId }))
        : Promise.resolve(failed(requestId, "stale-session"));
    }
    const answer = handleIntent(intent, host).finally(() => {
      this.starting = null;
    });
    this.starting = { key, answer };
    return answer;
  }
}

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
