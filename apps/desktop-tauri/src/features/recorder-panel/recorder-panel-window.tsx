import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { I18nProvider, messages, useTranslations, type Locale } from "@rumik/i18n";
import { applyColorScheme } from "@/app/theme";
import { isPlainEscape, type RecordingLevelStore } from "@rumik/web-ui";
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

type DraftIntent = Extract<PanelIntentBody["type"], "quick-note" | "add-line">;

export type RecorderPanelWindowProps = {
  transport: PanelTransport;
  /** Test seam: the clock the recorded time is read against. */
  clock?: () => number;
};

const NO_FAILURES: ReadonlySet<symbol> = new Set();

function Panel({ transport, clock = Date.now }: RecorderPanelWindowProps) {
  const t = useTranslations("recorder");
  const [snapshot, setSnapshot] = useState<PanelSnapshot | null>(null);
  const [now, setNow] = useState(clock);
  const [quick, setQuick] = useState("");
  const [line, setLine] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** A control failed while the panel was hidden: the error waits for the next time it opens. */
  const missedError = useRef(false);
  /** The controls that failed, or got no answer yet, since the last press. */
  const [failed, setFailed] = useState<ReadonlySet<symbol>>(NO_FAILURES);
  const [notReady, setNotReady] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const lineAt = useRef<number | null>(null);
  const waiting = useRef(
    new Map<string, { settle: (reply: PanelReply) => void; answer: Promise<boolean> }>(),
  );
  /** Request ids kept for a retry: "Intents" in `docs/features/desktop-tauri.md`. */
  const drafts = useRef<Record<DraftIntent, string | null>>({
    "quick-note": null,
    "add-line": null,
  });
  const snapshotRef = useRef<PanelSnapshot | null>(null);
  const profileRef = useRef<string | null>(null);
  const sessionId = snapshot?.session?.sessionId ?? null;
  const sessionRef = useRef<string | null>(null);
  sessionRef.current = sessionId;

  const levels = useMemo(() => createLevelStore(transport, () => sessionRef.current), [transport]);
  // The level event fires about six times a second for the whole app. A hidden panel, or one
  // that shows no recording, listens to none of them.
  const [shown, setShown] = useState(false);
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
      transport.onHello(() => transport.ready(shownRef.current)),
      transport.onBye((source) => {
        if (snapshotRef.current?.source !== source) return;
        // The panel window outlives the sign-out: nothing of that profile stays on it.
        snapshotRef.current = null;
        setNotReady(false);
        setSnapshot(null);
      }),
      transport.onReply((reply) => {
        const entry = waiting.current.get(reply.requestId);
        waiting.current.delete(reply.requestId);
        entry?.settle(reply);
      }),
      transport.onVisibility((visible) => {
        if (visible === shownRef.current) return;
        shownRef.current = visible;
        setShown(visible);
        if (visible) {
          setError(null);
          if (!missedError.current) setFailed(NO_FAILURES);
          missedError.current = false;
          transport.ready(true);
        }
      }),
    ];
    transport.ready(shownRef.current);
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
    if (!running || !shown) return;
    const id = window.setInterval(() => setNow(clock()), 250);
    return () => window.clearInterval(id);
  }, [running, shown, clock, snapshot?.seq]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (isPlainEscape(event)) transport.hide();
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
  // Measured here and not in an animation frame: WebKit runs none while the window is hidden.
  useLayoutEffect(() => report(true), [report, snapshot, notReady]);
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
      const draft = body.type === "quick-note" || body.type === "add-line" ? body.type : null;
      const requestId = (draft === null ? null : drafts.current[draft]) ?? crypto.randomUUID();
      const pending = waiting.current.get(requestId);
      if (pending !== undefined) return pending.answer;
      if (draft !== null) drafts.current[draft] = requestId;
      let settle = (_reply: PanelReply): void => {};
      const answer = new Promise<boolean>((resolve) => {
        const timer = window.setTimeout(() => {
          waiting.current.delete(requestId);
          resolve(false);
        }, REPLY_TIMEOUT_MS);
        settle = (reply) => {
          window.clearTimeout(timer);
          if (draft !== null && drafts.current[draft] === requestId) drafts.current[draft] = null;
          resolve(reply.ok);
        };
      });
      waiting.current.set(requestId, { settle, answer });
      transport.sendIntent({
        requestId,
        profileKey: current.profileKey,
        sessionId: activeSession,
        body,
      });
      return answer;
    },
    [transport],
  );

  const run = useCallback(
    async (body: PanelIntentBody, onOk?: () => void): Promise<void> => {
      setError(null);
      setFailed(NO_FAILURES);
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

  const direct = useCallback((action: () => Promise<unknown>): void => {
    const control = Symbol("control");
    const fail = (): void => {
      if (!shownRef.current) missedError.current = true;
      setFailed((before) => new Set(before).add(control));
    };
    missedError.current = false;
    setError(null);
    setFailed(NO_FAILURES);
    // A control behind a microphone that does not finish opening never answers.
    const timer = window.setTimeout(fail, REPLY_TIMEOUT_MS);
    action()
      .then(() => {
        setFailed((before) => {
          if (!before.has(control)) return before;
          const rest = new Set(before);
          rest.delete(control);
          return rest;
        });
      }, fail)
      .finally(() => window.clearTimeout(timer));
  }, []);

  if (snapshot === null) {
    return (
      <div ref={root} style={{ width: 344 }}>
        {notReady ? (
          <RecorderPanelNotReady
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
        // A recording that may still be on matters more than a note that was not saved.
        error={failed.size > 0 ? t("panel.controlFailed") : error}
        withShadow={false}
        onQuickChange={(text) => {
          drafts.current["quick-note"] = null;
          setQuick(text);
        }}
        onLineChange={(text) => {
          drafts.current["add-line"] = null;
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
