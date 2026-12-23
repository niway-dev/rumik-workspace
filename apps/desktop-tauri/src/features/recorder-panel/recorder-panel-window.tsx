import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { I18nProvider, messages, useTranslations, type Locale } from "@rumik/i18n";
import { applyColorScheme } from "@/app/theme";
import type { RecordingLevelStore } from "@rumik/web-ui";
import { RecorderPanelNotReady, RecorderPanelView } from "./recorder-panel-view";
import type { PanelLevels, PanelTransport } from "./panel-transport";
import {
  clockAt,
  supersedes,
  type PanelIntentBody,
  type PanelReply,
  type PanelSaved,
  type PanelSnapshot,
  type PanelTheme,
} from "./protocol";

/** How long the panel waits for a first snapshot before it says the main window is not ready. */
export const NOT_READY_AFTER_MS = 800;

/** How long an intent waits for the main window before the panel calls it failed. */
export const REPLY_TIMEOUT_MS = 6_000;

/** The panel paints the theme the snapshot names, with the main window's own classes. */
export function applyPanelTheme(theme: PanelTheme): void {
  applyColorScheme(theme === "dark");
}

function createLevelStore(transport: PanelTransport, sessionId: () => string | null) {
  let current = { me: null as number | null, them: null as number | null };
  const listeners = new Set<() => void>();
  const store: RecordingLevelStore = {
    getSnapshot: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const feed = (levels: PanelLevels): void => {
    if (levels.sessionId !== sessionId()) return;
    current = { me: levels.me, them: levels.them };
    for (const listener of listeners) listener();
  };
  const reset = (): void => {
    current = { me: null, them: null };
    for (const listener of listeners) listener();
  };
  /** Listens to the feed; the caller stops it whenever nobody can see the bars. */
  const listen = (): (() => void) => transport.onLevels(feed);
  return { store, reset, listen };
}

export type RecorderPanelWindowProps = {
  transport: PanelTransport;
  frame: "round" | "flush";
  /** Test seam: the clock the recorded time is read against. */
  clock?: () => number;
};

function Panel({ transport, frame, clock = Date.now }: RecorderPanelWindowProps) {
  const t = useTranslations("recorder");
  const [snapshot, setSnapshot] = useState<PanelSnapshot | null>(null);
  const [now, setNow] = useState(clock);
  const [quick, setQuick] = useState("");
  const [line, setLine] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notReady, setNotReady] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const lineAt = useRef<number | null>(null);
  const waiting = useRef(new Map<string, (reply: PanelReply) => void>());
  /** The last intent that got no answer in time: it may still be done, so a retry keeps its id. */
  const unanswered = useRef<{ key: string; requestId: string } | null>(null);
  const snapshotRef = useRef<PanelSnapshot | null>(null);
  const profileRef = useRef<string | null>(null);
  const sessionId = snapshot?.session?.sessionId ?? null;
  const sessionRef = useRef<string | null>(null);
  sessionRef.current = sessionId;

  const levels = useMemo(() => createLevelStore(transport, () => sessionRef.current), [transport]);
  // The level event fires about six times a second for the whole app. A hidden panel, or one
  // that shows no recording, listens to none of them.
  const [shown, setShown] = useState(true);
  const shownRef = useRef(shown);
  useEffect(() => levels.reset(), [levels, sessionId]);
  useEffect(() => {
    if (!shown || sessionId === null) return;
    return levels.listen();
  }, [levels, shown, sessionId]);

  useEffect(() => {
    const stops = [
      transport.onSnapshot((next) => {
        if (!supersedes(next, snapshotRef.current)) return;
        // A note typed in one workspace is not carried into another.
        if (profileRef.current !== null && profileRef.current !== next.profileKey) setQuick("");
        profileRef.current = next.profileKey;
        snapshotRef.current = next;
        setSnapshot(next);
      }),
      transport.onHello(() => {
        if (shownRef.current) transport.ready();
      }),
      transport.onBye((source) => {
        if (snapshotRef.current?.source !== source) return;
        // The panel window outlives the sign-out: nothing of that profile stays on it.
        snapshotRef.current = null;
        setNotReady(false);
        setSnapshot(null);
      }),
      transport.onReply((reply) => {
        const settle = waiting.current.get(reply.requestId);
        waiting.current.delete(reply.requestId);
        settle?.(reply);
      }),
      transport.onVisibility((visible) => {
        shownRef.current = visible;
        setShown(visible);
        if (visible) {
          setError(null);
          transport.ready();
        }
      }),
    ];
    transport.ready();
    return () => {
      for (const stop of stops) stop();
    };
  }, [transport]);

  useEffect(() => {
    if (snapshot !== null) return;
    const id = window.setTimeout(() => setNotReady(true), NOT_READY_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [snapshot]);

  useEffect(() => {
    if (snapshot !== null) applyPanelTheme(snapshot.theme);
  }, [snapshot?.theme]);

  // Rust sets the member's theme on this window too, so its own colour scheme changes the moment
  // the setting or the system appearance does, even while the main window is hidden and sends
  // nothing.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = (): void => applyPanelTheme(query.matches ? "dark" : "light");
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    // A new recording starts with an empty field; text typed for another would not belong to it.
    setLine("");
    lineAt.current = null;
  }, [sessionId]);

  const running = snapshot?.session?.running ?? false;
  useEffect(() => {
    setNow(clock());
    if (!running) return;
    const id = window.setInterval(() => setNow(clock()), 250);
    return () => window.clearInterval(id);
  }, [running, clock, snapshot?.seq]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") transport.hide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [transport]);

  const lastHeight = useRef(0);
  const report = useCallback(
    (force: boolean) => {
      const element = root.current;
      if (element === null) return;
      const height = Math.ceil(element.getBoundingClientRect().height);
      if (height <= 0 || (!force && height === lastHeight.current)) return;
      lastHeight.current = height;
      transport.fit(height);
    },
    [transport],
  );
  useEffect(() => {
    const frameId = requestAnimationFrame(() => report(true));
    return () => cancelAnimationFrame(frameId);
  }, [report, snapshot]);
  useEffect(() => {
    const element = root.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => report(false));
    observer.observe(element);
    return () => observer.disconnect();
  }, [report, snapshot !== null]);

  /** Sends an intent and resolves with whether the main window did it. */
  const send = useCallback(
    (body: PanelIntentBody): Promise<boolean> => {
      const current = snapshotRef.current;
      if (current === null) return Promise.resolve(false);
      const activeSession = current.session?.sessionId ?? null;
      // A quick note is the same one whether or not a recording started in between.
      const key = JSON.stringify([
        current.profileKey,
        body.type === "quick-note" ? null : activeSession,
        body,
      ]);
      const requestId =
        unanswered.current?.key === key ? unanswered.current.requestId : crypto.randomUUID();
      unanswered.current = null;
      return new Promise<boolean>((resolve) => {
        const timer = window.setTimeout(() => {
          waiting.current.delete(requestId);
          unanswered.current = { key, requestId };
          resolve(false);
        }, REPLY_TIMEOUT_MS);
        waiting.current.set(requestId, (reply) => {
          window.clearTimeout(timer);
          resolve(reply.ok);
        });
        transport.sendIntent({
          requestId,
          profileKey: current.profileKey,
          sessionId: activeSession,
          body,
        });
      });
    },
    [transport],
  );

  const run = useCallback(
    async (body: PanelIntentBody, onOk?: () => void): Promise<void> => {
      setError(null);
      const ok = await send(body);
      if (ok) {
        // Opening a note or the settings happens in the main window, which may be hidden.
        if (body.type === "open-note" || body.type === "open-settings")
          transport.action("showWindow");
        onOk?.();
      } else setError(t("panel.failed"));
    },
    [send, t, transport],
  );

  const direct = useCallback(
    (action: () => Promise<unknown>): void => {
      setError(null);
      action().catch(() => setError(t("panel.failed")));
    },
    [t],
  );

  if (snapshot === null) {
    return (
      <div ref={root} style={{ width: 344 }}>
        {notReady ? (
          <RecorderPanelNotReady
            frame={frame}
            onShowWindow={() => transport.action("showWindow")}
            onQuit={() => transport.action("quit")}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div ref={root} style={{ width: 344 }}>
      <RecorderPanelView
        snapshot={snapshot}
        now={now}
        levels={levels.store}
        quick={quick}
        line={line}
        error={error}
        frame={frame}
        withShadow={false}
        onQuickChange={setQuick}
        onLineChange={(text) => {
          if (line === "" && text !== "" && snapshot.session !== null) {
            lineAt.current = clockAt(snapshot.session, clock());
          }
          setLine(text);
        }}
        onSubmitQuick={() => {
          if (quick.trim() === "") return;
          void run({ type: "quick-note", text: quick }, () => setQuick(""));
        }}
        onSubmitLine={() => {
          if (line.trim() === "" || snapshot.session === null) return;
          const atMs = lineAt.current ?? clockAt(snapshot.session, clock());
          void run({ type: "add-line", text: line, atMs }, () => {
            setLine("");
            lineAt.current = null;
          });
        }}
        onPause={() => direct(() => transport.pause())}
        onResume={() => direct(() => transport.resume())}
        onStop={() => direct(() => transport.stop())}
        onMute={(muted) => direct(() => transport.setMicMuted(muted))}
        onKeep={() => direct(() => transport.keepRecording())}
        onOpenNote={(noteId) => void run({ type: "open-note", noteId })}
        onRecordVoice={() => void run({ type: "record-voice" })}
        onRecordMeeting={() => void run({ type: "record-meeting" })}
        onContinue={(saved: PanelSaved) => void run({ type: "continue", noteId: saved.noteId })}
        onShowWindow={() => transport.action("showWindow")}
        onOpenSettings={() => void run({ type: "open-settings" })}
        onQuit={() => transport.action("quit")}
      />
    </div>
  );
}

/** The panel has no settings of its own: its language arrives with each snapshot. */
export function RecorderPanelWindow(props: RecorderPanelWindowProps) {
  const { transport } = props;
  const follow = useCallback(
    (apply: (locale: Locale) => void) => transport.onSnapshot((snapshot) => apply(snapshot.locale)),
    [transport],
  );
  return (
    <I18nProvider initialLocale="en" messagesByLocale={messages} subscribeExternal={follow}>
      <Panel {...props} />
    </I18nProvider>
  );
}
