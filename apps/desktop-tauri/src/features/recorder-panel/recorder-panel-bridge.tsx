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
import type { DictationSnapshot } from "../notes/dictation/dictation-controller";
import { useDictationActions } from "../notes/dictation/dictation-provider";
import { IntentRunner, type IntentHost } from "./intent-handler";
import { SegmentLines } from "./segment-lines";
import { SessionMemory, hasSession } from "./session-memory";
import { buildSnapshot, recentsOf, sessionIdOf } from "./snapshot-builder";
import {
  PANEL_EVENTS,
  isIntent,
  type PanelAvailability,
  type PanelReply,
  type PanelTheme,
} from "./protocol";

/** Snapshots follow the dictation state at most this often: the panel counts the clock itself. */
const SNAPSHOT_EVERY_MS = 200;
/** A hidden panel is kept current too, so it opens at once on the right content; more slowly. */
const HIDDEN_SNAPSHOT_EVERY_MS = 1_000;
const AVAILABILITY_EVERY_MS = 5_000;
const QUICK_TITLE_MAX = 80;

const DARK = "(prefers-color-scheme: dark)";

/** The scheme the main window shows now; read fresh because a hidden window may miss a change. */
const currentTheme = (): PanelTheme => (window.matchMedia(DARK).matches ? "dark" : "light");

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

/**
 * Feeds the menu bar panel. The panel is a thin window; this is its other half, living in the main
 * window (which stays alive while hidden) next to the notes, the sync engine and the dictation
 * controller. It sends snapshots while the panel is open and, less often, while it is hidden, and
 * answers every intent.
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
  const sessionId = useRef<string | null>(null);
  const lines = useMemo(() => new SegmentLines(), []);
  const memory = useMemo(() => new SessionMemory(), []);
  const intents = useMemo(() => new IntentRunner(), []);
  const source = useMemo(() => crypto.randomUUID(), []);
  const seq = useRef(0);
  const visible = useRef(false);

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

  /** The title the recording shows: its own, else its note's, else the untitled word. */
  const titleOf = useCallback((state: DictationSnapshot): string => {
    const { notes: rows, t: tr } = latest.current;
    const note = rows?.find((entry) => entry.id === (state.targetNoteId ?? state.noteId));
    return (
      state.recordingTitle ??
      (note !== undefined && note.title.trim() !== "" ? note.title : tr("dictation.untitled"))
    );
  }, []);

  const build = useCallback(() => {
    const now = Date.now();
    const current = latest.current;
    const dictationState = current.dictation.getSnapshot();
    return buildSnapshot({
      source,
      seq: ++seq.current,
      profileKey: current.profileKey,
      locale: current.locale,
      theme: currentTheme(),
      now,
      dictation: dictationState,
      sessionId: sessionId.current,
      title: titleOf(dictationState),
      lines: lines.of(sessionId.current),
      voice: current.voice,
      meeting: current.meeting,
      saved: memory.saved,
      recents: recentsOf(
        current.notes ?? [],
        memory.recorded,
        now,
        current.locale,
        current.t("dictation.untitled"),
      ),
    });
  }, [lines, memory, source, titleOf]);

  const timer = useRef<number | null>(null);
  const send = useCallback(() => {
    if (!isTauri()) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    void emit(PANEL_EVENTS.snapshot, build());
  }, [build]);
  const sendSoon = useCallback(() => {
    if (timer.current !== null) return;
    timer.current = window.setTimeout(
      send,
      visible.current ? SNAPSHOT_EVERY_MS : HIDDEN_SNAPSHOT_EVERY_MS,
    );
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
  // The provider builds its controller after the first render, so this follows `dictation` itself:
  // a subscription taken once would stay on the inert one and hear nothing.
  useEffect(() => {
    let phase: string | null = null;
    const follow = (): void => {
      const state = dictation.getSnapshot();
      memory.observe(state, Date.now(), titleOf(state));
      // The clock and the text of a recording wait for the panel to open.
      if (visible.current || state.phase !== phase) sendSoon();
      phase = state.phase;
    };
    follow();
    return dictation.subscribe(follow);
  }, [dictation, memory, titleOf, sendSoon]);

  useEffect(() => {
    if (!isTauri()) return;
    const stops: Array<Promise<() => void>> = [];
    stops.push(
      events.dictationStateChanged.listen((event) => {
        const next = hasSession(event.payload.phase) ? event.payload.sessionId : null;
        if (visible.current || next !== sessionId.current) sendSoon();
        sessionId.current = next;
      }),
      events.sttTranscriptSegment.listen((event) => {
        lines.record(event.payload);
        if (visible.current) sendSoon();
      }),
      events.recorderPanelVisibility.listen((event) => {
        visible.current = event.payload.visible;
        if (event.payload.visible) {
          send();
          void refreshAvailability().finally(send);
        }
      }),
      listen<{ open?: boolean } | null>(PANEL_EVENTS.ready, (event) => {
        if (event.payload?.open === true) visible.current = true;
        send();
      }),
    );
    // The panel may have opened before this sender was listening (a slow start, another workspace):
    // say so once everything listens, and an open panel asks again.
    let live = true;
    void Promise.all(stops).then(
      () => {
        if (live) void emit(PANEL_EVENTS.hello, null);
      },
      () => {},
    );
    return () => {
      live = false;
      for (const stop of stops) void stop.then((unlisten) => unlisten());
    };
  }, [lines, sendSoon, send, refreshAvailability]);

  // This sender goes away with its workspace; the panel window does not, so it is told to forget.
  useEffect(
    () => () => {
      visible.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      if (isTauri()) void emit(PANEL_EVENTS.bye, { source });
    },
    [source],
  );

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
        type: "focus",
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
          sessionId: hasSession(dictationState.phase)
            ? sessionIdOf(sessionId.current, dictationState)
            : null,
          savedNoteId: memory.saved?.noteId ?? null,
          voice: latest.current.voice,
          meeting: latest.current.meeting,
        };
      },
      recordVoice: () => startRecording("voice"),
      recordMeeting: () => startRecording("meeting"),
      continueSaved: async () => {
        const row = memory.saved;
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
        latest.current.dispatch({
          type: "focus",
          location: { kind: "settings", page: "notes" },
          id: createTabId(),
        }),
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
  }, [memory]);

  useEffect(() => {
    if (!isTauri()) return;
    const stop = listen<unknown>(PANEL_EVENTS.intent, (event) => {
      if (!isIntent(event.payload)) return;
      void intents.run(event.payload, host).then((reply: PanelReply) => {
        void emit(PANEL_EVENTS.reply, reply);
        if (reply.ok) sendSoon();
      });
    });
    return () => void stop.then((unlisten) => unlisten());
  }, [host, intents, sendSoon]);

  return null;
}
