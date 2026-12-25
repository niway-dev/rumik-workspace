import { emit, listen } from "@tauri-apps/api/event";
import { commands, events, type PanelAction } from "../../bindings";
import {
  PANEL_EVENTS,
  byeSource,
  isReply,
  isSnapshot,
  type PanelIntent,
  type PanelReply,
  type PanelSnapshot,
} from "./protocol";

export type Unsubscribe = () => void;

export type PanelLevels = { sessionId: string; me: number | null; them: number | null };

/** Everything the panel window talks to; a test or the design harness hands in a fake. */
export type PanelTransport = {
  onSnapshot(listener: (snapshot: PanelSnapshot) => void): Unsubscribe;
  onReply(listener: (reply: PanelReply) => void): Unsubscribe;
  /** A sender started in the main window and does not know yet whether the panel is open. */
  onHello(listener: () => void): Unsubscribe;
  /** The sender `source` is gone, and with it the profile it was showing. */
  onBye(listener: (source: string) => void): Unsubscribe;
  onVisibility(listener: (visible: boolean) => void): Unsubscribe;
  onLevels(listener: (levels: PanelLevels) => void): Unsubscribe;
  /**
   * Asks the main window for a snapshot, once every listener registered so far really listens:
   * an answer sent before that would be lost. `open` says whether the panel is on screen.
   */
  ready(open: boolean): void;
  sendIntent(intent: PanelIntent): void;
  fit(height: number): void;
  hide(): void;
  action(action: PanelAction): void;
  pause(): Promise<unknown>;
  resume(): Promise<unknown>;
  stop(): Promise<unknown>;
  setMicMuted(muted: boolean): Promise<unknown>;
  keepRecording(): Promise<unknown>;
};

export function createTauriPanelTransport(): PanelTransport {
  // Tauri registers a listener asynchronously; `ready` waits for the ones still on their way.
  const registering = new Set<Promise<unknown>>();
  function subscribe<T>(
    start: (handler: (payload: T) => void) => Promise<() => void>,
    listener: (payload: T) => void,
  ): Unsubscribe {
    let live = true;
    const pending = start((payload) => {
      if (live) listener(payload);
    });
    registering.add(pending);
    const settled = (): void => void registering.delete(pending);
    pending.then(settled, settled);
    return () => {
      live = false;
      void pending.then((unlisten) => unlisten());
    };
  }
  return {
    onSnapshot: (listener) =>
      subscribe<unknown>(
        (handler) => listen(PANEL_EVENTS.snapshot, (event) => handler(event.payload)),
        (payload) => {
          if (isSnapshot(payload)) listener(payload);
        },
      ),
    onReply: (listener) =>
      subscribe<unknown>(
        (handler) => listen(PANEL_EVENTS.reply, (event) => handler(event.payload)),
        (payload) => {
          if (isReply(payload)) listener(payload);
        },
      ),
    onHello: (listener) =>
      subscribe<unknown>((handler) => listen(PANEL_EVENTS.hello, () => handler(null)), listener),
    onBye: (listener) =>
      subscribe<unknown>(
        (handler) => listen(PANEL_EVENTS.bye, (event) => handler(event.payload)),
        (payload) => {
          const source = byeSource(payload);
          if (source !== null) listener(source);
        },
      ),
    onVisibility: (listener) =>
      subscribe<boolean>(
        (handler) =>
          events.recorderPanelVisibility.listen((event) => handler(event.payload.visible)),
        listener,
      ),
    onLevels: (listener) =>
      subscribe<PanelLevels>(
        (handler) => events.dictationLevels.listen((event) => handler(event.payload)),
        listener,
      ),
    ready: (open) =>
      void Promise.allSettled(registering).then(() => emit(PANEL_EVENTS.ready, { open })),
    sendIntent: (intent) => void emit(PANEL_EVENTS.intent, intent),
    fit: (height) => void commands.recorderPanelFit(height),
    hide: () => void commands.recorderPanelHide(),
    action: (action) => void commands.recorderPanelAction(action),
    pause: () => commands.dictationPause(),
    resume: () => commands.dictationResume(),
    stop: () => commands.dictationStop(),
    setMicMuted: (muted) => commands.dictationSetMicMuted(muted),
    keepRecording: () => commands.dictationKeepRecording(),
  };
}
