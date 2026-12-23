import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { useLocale, useTranslations } from "@rumik/i18n";
import { useNoteActions, useNotes, useReplicaRows } from "@rumik/sync-react";
import { formatClock } from "@rumik/web-ui";
import { events } from "@/bindings";
import { useNoteServer } from "@/features/notes/use-note-server";
import { useReplicaKey } from "@/features/sync/desktop-sync-provider";
import { useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import { createTabId } from "@/features/tabs/tabs-storage";
import { useDictationActions } from "../notes/dictation/dictation-provider";
import { handleIntent, type IntentHost } from "./intent-handler";
import { SegmentLines } from "./segment-lines";
import { buildSnapshot, recentsOf, type SessionFacts } from "./snapshot-builder";
import {
  PANEL_EVENTS,
  isIntent,
  type PanelAvailability,
  type PanelReply,
  type PanelSaved,
  type PanelTheme,
} from "./protocol";

/** Snapshots follow the dictation state at most this often: the panel counts the clock itself. */
const SNAPSHOT_EVERY_MS = 200;
const AVAILABILITY_EVERY_MS = 5_000;
const QUICK_TITLE_MAX = 80;

const DARK = "(prefers-color-scheme: dark)";

function useResolvedTheme(): PanelTheme {
  const [dark, setDark] = useState(() => window.matchMedia(DARK).matches);
  useEffect(() => {
    const query = window.matchMedia(DARK);
    const apply = (): void => setDark(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  return dark ? "dark" : "light";
}

const quickDoc = (text: string) => ({
  type: "doc",
  content: text.split(/\n+/).map((line) => ({
    type: "paragraph",
    content: line === "" ? [] : [{ type: "text", text: line }],
  })),
});

// contract: the three fields below come from `DictationStateChanged`, which the controller does
// not mirror yet. When it does, read them from its snapshot and drop this listener.
function factsOf(event: {
  sessionId: string;
  device: string | null;
  micMuted?: boolean;
  silence?: { silentMs: number; stopInMs: number | null } | null;
  pauseStopInMs?: number | null;
}): SessionFacts {
  return {
    sessionId: event.sessionId,
    micDevice: event.device,
    micMuted: event.micMuted ?? false,
    silence: event.silence ?? null,
    pauseStopInMs: event.pauseStopInMs ?? null,
    receivedAt: Date.now(),
  };
}

/**
 * Feeds the menu bar panel. The panel is a thin window; this is its other half, living in the main
 * window (which stays alive while hidden) next to the notes, the sync engine and the dictation
 * controller. It sends snapshots only while the panel is open, and answers every intent.
 */
export function RecorderPanelBridge() {
  const t = useTranslations();
  const locale = useLocale();
  const theme = useResolvedTheme();
  const profileKey = useReplicaKey();
  const workspaces = useReplicaRows("workspaces");
  const workspaceId = workspaces?.[0]?.id ?? "";
  const notes = useNotes();
  const server = useNoteServer(workspaceId);
  const actions = useNoteActions(workspaceId, server);
  const dictation = useDictationActions();
  const { dispatch } = useDesktopTabs();

  const [voice, setVoice] = useState<PanelAvailability>({ enabled: false, reason: null });
  const [meeting, setMeeting] = useState<PanelAvailability>({ enabled: false, reason: null });
  const saved = useRef<PanelSaved | null>(null);
  const facts = useRef<SessionFacts | null>(null);
  const lines = useMemo(() => new SegmentLines(), []);
  const recorded = useRef(new Set<string>());
  const seq = useRef(0);
  const visible = useRef(false);
  const lastSession = useRef<{
    noteId: string;
    kind: "voice" | "meeting";
    recordingId: string | null;
    title: string;
    ms: number;
  } | null>(null);

  const latest = useRef({
    profileKey,
    locale,
    theme,
    notes,
    voice,
    meeting,
    t,
    actions,
    dispatch,
    dictation,
  });
  latest.current = {
    profileKey,
    locale,
    theme,
    notes,
    voice,
    meeting,
    t,
    actions,
    dispatch,
    dictation,
  };

  const clockMs = useCallback((): number | null => {
    const snapshot = latest.current.dictation.getSnapshot();
    if (snapshot.phase === "idle") return null;
    const live =
      snapshot.phase === "listening" && snapshot.resumedAt !== null
        ? Math.max(0, Date.now() - snapshot.resumedAt)
        : 0;
    return snapshot.baseMs + snapshot.elapsedMs + live;
  }, []);

  const build = useCallback(() => {
    const now = Date.now();
    const current = latest.current;
    const dictationState = current.dictation.getSnapshot();
    const noteId = dictationState.targetNoteId ?? dictationState.noteId;
    const note = current.notes?.find((entry) => entry.id === noteId);
    const title =
      dictationState.recordingTitle ??
      (note !== undefined && note.title.trim() !== ""
        ? note.title
        : current.t("dictation.untitled"));
    const snapshot = buildSnapshot({
      seq: ++seq.current,
      profileKey: current.profileKey,
      locale: current.locale,
      theme: current.theme,
      now,
      dictation: dictationState,
      facts: facts.current,
      title,
      lines: lines.of(facts.current?.sessionId ?? null),
      voice: current.voice,
      meeting: current.meeting,
      saved: saved.current,
      recents: recentsOf(
        current.notes ?? [],
        recorded.current,
        now,
        current.locale,
        current.t("dictation.untitled"),
      ),
    });
    if (snapshot.session !== null && snapshot.session.noteId !== null) {
      recorded.current.add(snapshot.session.noteId);
      lastSession.current = {
        noteId: snapshot.session.noteId,
        kind: snapshot.session.mode,
        recordingId: snapshot.session.recordingId,
        title: snapshot.session.title,
        ms: snapshot.session.elapsedMs,
      };
    }
    return snapshot;
  }, [lines]);

  const timer = useRef<number | null>(null);
  const send = useCallback(() => {
    if (!visible.current || !isTauri()) return;
    void emit(PANEL_EVENTS.snapshot, build());
  }, [build]);
  const sendSoon = useCallback(() => {
    if (!visible.current || timer.current !== null) return;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      send();
    }, SNAPSHOT_EVERY_MS);
  }, [send]);

  const refreshAvailability = useCallback(async () => {
    const { dictation: actionsNow, t: tr } = latest.current;
    const [enabled, meetingState] = await Promise.all([
      actionsNow.isEnabled(),
      actionsNow.meetingAvailability(),
    ]);
    setVoice({ enabled, reason: enabled ? null : tr("recorder.panel.voiceOff") });
    const meetingOk = enabled && meetingState.enabled && meetingState.supported;
    setMeeting({
      enabled: meetingOk,
      reason: meetingOk
        ? null
        : !enabled
          ? tr("recorder.panel.voiceOff")
          : !meetingState.supported
            ? (meetingState.reason ?? tr("recorder.panel.meetingUnavailable"))
            : tr("recorder.panel.meetingOff"),
    });
  }, []);

  // Changes of anything the panel shows go out, throttled.
  useEffect(() => {
    sendSoon();
  }, [sendSoon, voice, meeting, notes, locale, theme, profileKey]);
  useEffect(
    () =>
      latest.current.dictation.subscribe(() => {
        const phase = latest.current.dictation.getSnapshot().phase;
        if (phase === "idle") {
          const last = lastSession.current;
          if (last !== null && saved.current?.noteId !== last.noteId) {
            saved.current = {
              noteId: last.noteId,
              title: last.title,
              kind: last.kind,
              recordingId: last.recordingId,
              durationMs: last.ms,
            };
          }
        } else {
          saved.current = null;
        }
        sendSoon();
      }),
    [sendSoon],
  );

  useEffect(() => {
    if (!isTauri()) return;
    const stops: Array<Promise<() => void>> = [];
    stops.push(
      events.dictationStateChanged.listen((event) => {
        if (event.payload.phase === "idle") facts.current = null;
        else facts.current = factsOf(event.payload);
        sendSoon();
      }),
      events.sttTranscriptSegment.listen((event) => {
        lines.record(event.payload, clockMs());
        sendSoon();
      }),
      events.recorderPanelVisibility.listen((event) => {
        visible.current = event.payload.visible;
        if (event.payload.visible) {
          void refreshAvailability().finally(send);
        }
      }),
      listen(PANEL_EVENTS.ready, () => {
        if (visible.current) send();
      }),
    );
    return () => {
      for (const stop of stops) void stop.then((unlisten) => unlisten());
    };
  }, [lines, clockMs, sendSoon, send, refreshAvailability]);

  useEffect(() => {
    void refreshAvailability();
    const id = window.setInterval(() => {
      if (visible.current) void refreshAvailability();
    }, AVAILABILITY_EVERY_MS);
    return () => window.clearInterval(id);
  }, [refreshAvailability]);

  const host = useMemo<IntentHost>(() => {
    const openNote = (noteId: string): void =>
      latest.current.dispatch({
        type: "go",
        location: { kind: "notes", noteId },
        id: createTabId(),
      });
    const startRecording = async (kind: "voice" | "meeting"): Promise<void> => {
      const created = await latest.current.actions.createNote(
        kind === "meeting" ? { mode: "meeting" } : {},
      );
      openNote(created.noteId);
      await latest.current.dictation.recordInNote(created.noteId, kind);
    };
    return {
      context: () => {
        const dictationState = latest.current.dictation.getSnapshot();
        return {
          profileKey: latest.current.profileKey,
          sessionId:
            dictationState.phase === "idle" ? null : (facts.current?.sessionId ?? "session"),
          savedNoteId: saved.current?.noteId ?? null,
          voice: latest.current.voice,
          meeting: latest.current.meeting,
        };
      },
      recordVoice: () => startRecording("voice"),
      recordMeeting: () => startRecording("meeting"),
      continueSaved: async () => {
        const row = saved.current;
        if (row === null) throw new Error("Nothing to continue.");
        openNote(row.noteId);
        await latest.current.dictation.recordInNote(row.noteId, row.kind, {
          ...(row.recordingId === null ? {} : { recordingId: row.recordingId }),
          title: row.title,
          baseMs: row.durationMs,
        });
      },
      openNote,
      openSettings: () =>
        latest.current.dispatch({ type: "go", location: { kind: "settings" }, id: createTabId() }),
      quickNote: async (text) => {
        const first = text.split(/\n+/)[0] ?? text;
        await latest.current.actions.createNote({
          title: first.slice(0, QUICK_TITLE_MAX),
          content: quickDoc(text),
        });
      },
      addLine: async (text, atMs) => {
        const dictationState = latest.current.dictation.getSnapshot();
        const noteId = dictationState.targetNoteId ?? dictationState.noteId;
        if (noteId === null) throw new Error("The recording has no note yet.");
        latest.current.dictation.appendUserLine(noteId, [
          { text: formatClock(atMs), code: true },
          { text: ` ${text}` },
        ]);
      },
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const stop = listen<unknown>(PANEL_EVENTS.intent, (event) => {
      if (!isIntent(event.payload)) return;
      void handleIntent(event.payload, host).then((reply: PanelReply) => {
        void emit(PANEL_EVENTS.reply, reply);
        if (reply.ok) sendSoon();
      });
    });
    return () => void stop.then((unlisten) => unlisten());
  }, [host, sendSoon]);

  return null;
}
