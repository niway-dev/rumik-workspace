import * as stylex from "@stylexjs/stylex";
import { recordingAttrs, type RecordingBlockAttrs, type RecordingKind } from "@rumik/markdown";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Mic, MoreHorizontal, Pause, Play, Square, Users } from "lucide-react";
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { Button } from "../../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import {
  bucketPeaks,
  CHANNEL_MIXES,
  hasAudioContext,
  useChannelMix,
  type ChannelMix,
} from "./audio-mix";
import {
  DEFAULT_RECORDING_LABELS,
  RecordingBlockContext,
  type ActiveRecording,
  type RecordingAudio,
  type RecordingAudioPart,
  type RecordingBlockLabels,
} from "./recording-block-context";
import { assignAudioParts, formatClock, noteContentSummary } from "./recording-model";

/** Lines a finished recording shows before it collapses the rest. */
const PREVIEW_LINES = 4;

const pulse = stylex.keyframes({
  "0%": { opacity: 1 },
  "50%": { opacity: 0.35 },
  "100%": { opacity: 1 },
});
const level = stylex.keyframes({
  "0%": { transform: "scaleY(0.3)" },
  "50%": { transform: "scaleY(1)" },
  "100%": { transform: "scaleY(0.3)" },
});
const REDUCED = "@media (prefers-reduced-motion: reduce)";

const styles = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    fontSize: "13px",
    lineHeight: 1.5,
    marginBlock: "10px",
    whiteSpace: "normal",
  },
  live: { borderColor: `color-mix(in srgb, ${v5.danger} 45%, transparent)` },
  paused: { borderColor: v5.dline },
  // A ring, not a border: the live card paints its own red border, which used to hide the selection.
  selected: {
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
  },
  head: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    padding: "8px 10px",
  },
  icon: { color: v5.ink2, display: "inline-flex", flex: "0 0 auto" },
  dot: {
    animationDuration: "1.4s",
    animationIterationCount: "infinite",
    animationName: { default: pulse, [REDUCED]: "none" },
    backgroundColor: v5.danger,
    borderRadius: "999px",
    flex: "0 0 auto",
    height: "8px",
    width: "8px",
  },
  dotPaused: { animationName: "none", backgroundColor: v5.dink },
  title: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    fieldSizing: "content",
    fontFamily: "inherit",
    fontSize: "13px",
    fontWeight: 600,
    maxWidth: "260px",
    minWidth: "60px",
    padding: 0,
  },
  clock: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: "12px" },
  meta: { color: v5.ink3, fontSize: "12px" },
  spacer: { alignSelf: "stretch", flex: "1 1 auto" },
  levels: { alignItems: "center", display: "inline-flex", gap: "2px", height: "14px" },
  level: {
    animationDuration: "0.9s",
    animationIterationCount: "infinite",
    animationName: { default: level, [REDUCED]: "none" },
    backgroundColor: v5.ink3,
    borderRadius: "1px",
    height: "100%",
    width: "2px",
  },
  stop: { borderColor: v5.danger, color: v5.danger },
  banner: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    fontSize: "12px",
    margin: 0,
    padding: "6px 10px",
  },
  wave: { color: v5.ink3, height: "26px", paddingInline: "10px", width: "calc(100% - 20px)" },
  waveSeek: { cursor: "pointer" },
  barPlayed: { fill: v5Accent.acc },
  barRest: { fill: v5.ink3 },
  body: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "8px 10px",
  },
  line: {
    alignItems: "baseline",
    display: "grid",
    gap: "10px",
    gridTemplateColumns: "minmax(44px, auto) 1fr auto",
  },
  speaker: {
    color: v5.ink3,
    fontSize: "11px",
    fontWeight: 600,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
  },
  mine: { color: v5Accent.acc },
  text: { overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
  // What is being heard right now: not committed yet, so it reads as provisional.
  partialText: { color: v5.ink2, fontStyle: "italic" },
  caret: {
    animationDuration: "1.1s",
    animationIterationCount: "infinite",
    animationName: { default: pulse, [REDUCED]: "none" },
    backgroundColor: v5.ink3,
    borderRadius: "1px",
    display: "inline-block",
    height: "12px",
    width: "2px",
  },
  stamp: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: "inherit",
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "inherit",
    padding: 0,
    textDecoration: { default: "none", ":hover": "underline" },
  },
  muted: { color: v5.ink3, fontSize: "12px" },
  emptyBody: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  foot: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    padding: "6px 10px",
  },
  menu: { display: "flex", flexDirection: "column", gap: "8px", maxWidth: "260px" },
  row: { alignItems: "center", display: "flex", gap: "4px" },
  error: { color: v5.danger, fontSize: "12px", margin: 0 },
});

/** The time now, ticking every second while `running`. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

const durationText = (ms: number, kind: RecordingKind): string => {
  if (kind === "meeting") return formatClock(ms);
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

const timeOfDay = (epoch: number) =>
  new Date(epoch).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function speakerName(speaker: string, labels: RecordingBlockLabels): string {
  return speaker === "me" ? labels.me : speaker === "them" ? labels.them : speaker;
}

function TitleInput({
  value,
  readOnly,
  placeholder,
  label,
  onChange,
}: {
  value: string;
  readOnly: boolean;
  placeholder: string;
  label: string;
  onChange(title: string): void;
}) {
  // A local draft: the node's own value arrives a frame later, which would move the caret.
  const [draft, setDraft] = useState(value);
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setDraft(value);
  }
  return (
    <input
      aria-label={label}
      value={draft}
      readOnly={readOnly}
      placeholder={placeholder}
      onChange={(event) => {
        setDraft(event.target.value);
        setLast(event.target.value);
        onChange(event.target.value);
      }}
      {...stylex.props(styles.title)}
    />
  );
}

/** How far a pointer or a key moves the playhead, as a fraction of the recording. */
const SEEK_STEP = 0.05;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The bars of a recording's waveform. With `onSeek` it is a slider: a click jumps there, and the
 * arrow keys step by {@link SEEK_STEP}. Bars before `progress` take the accent, the rest stay muted.
 */
function Waveform({
  peaks,
  progress = 0,
  onSeek,
  label,
}: {
  peaks: readonly number[];
  progress?: number;
  onSeek?: (ratio: number) => void;
  label?: string;
}) {
  const bars = bucketPeaks(peaks);
  if (bars.length === 0) return null;
  const played = Math.round(clamp01(progress) * bars.length);
  const seekable = onSeek !== undefined;
  return (
    <svg
      {...(seekable
        ? {
            role: "slider",
            tabIndex: 0,
            "aria-label": label,
            "aria-valuemin": 0,
            "aria-valuemax": 100,
            "aria-valuenow": Math.round(clamp01(progress) * 100),
            onClick: (event: MouseEvent<SVGSVGElement>) => {
              const box = event.currentTarget.getBoundingClientRect();
              if (box.width === 0) return;
              onSeek(clamp01((event.clientX - box.left) / box.width));
            },
            onKeyDown: (event: KeyboardEvent<SVGSVGElement>) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              onSeek(clamp01(progress + (event.key === "ArrowRight" ? SEEK_STEP : -SEEK_STEP)));
            },
          }
        : { "aria-hidden": true })}
      focusable="false"
      viewBox={`0 0 ${bars.length} 100`}
      preserveAspectRatio="none"
      {...stylex.props(styles.wave, seekable && styles.waveSeek)}
    >
      {bars.map((height, index) => {
        const h = Math.max(2, height * 100);
        return (
          <rect
            key={index}
            x={index}
            y={(100 - h) / 2}
            width={0.7}
            height={h}
            {...stylex.props(index < played ? styles.barPlayed : styles.barRest)}
          />
        );
      })}
    </svg>
  );
}

/** Play, the channel mix and delete for the saved parts of one recording, with its waveform. */
function RecordingPlayer({
  parts,
  audio,
  busy,
  labels,
  registerSeek,
  onRegenerate,
  regenerating,
}: {
  parts: readonly RecordingAudioPart[];
  audio: RecordingAudio;
  /** A session writes into this note: its audio cannot be deleted now. */
  busy: boolean;
  labels: RecordingBlockLabels;
  /** Hands the card a way to jump to a time of the whole recording (a clicked transcript line). */
  registerSeek?(seek: ((offsetMs: number) => void) | null): void;
  /** Regenerates the transcript of this recording; without it the menu offers no such row. */
  onRegenerate?(): void;
  regenerating?: boolean;
}) {
  const element = useRef<HTMLAudioElement>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [broken, setBroken] = useState(false);
  const [mix, setMix] = useState<ChannelMix>("both");
  const [peaks, setPeaks] = useState<number[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [length, setLength] = useState(0);
  const stereo = parts.some((part) => part.stereo) && hasAudioContext();
  const resume = useChannelMix(element, stereo, mix);
  const part = parts[Math.min(index, parts.length - 1)]!;
  const withPeaks = parts
    .filter((entry) => entry.hasPeaks)
    .map((entry) => entry.audioId)
    .join(",");
  const load = useRef(audio.loadPeaks);
  load.current = audio.loadPeaks;

  useEffect(() => {
    if (withPeaks === "") return;
    let live = true;
    Promise.all(withPeaks.split(",").map((id) => load.current(id))).then(
      (all) => {
        if (live) setPeaks(all.flat());
      },
      // The waveform is decoration: without it the player still works.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [withPeaks]);

  const start = () => {
    resume();
    void element.current?.play()?.catch?.(() => setBroken(true));
  };
  // The next part of the same recording plays on, and so does a jump into another part.
  const continuing = useRef(false);
  const pendingSeek = useRef<number | null>(null);
  useEffect(() => {
    if (!continuing.current && pendingSeek.current === null) return;
    continuing.current = false;
    start();
    // `start` only reads refs.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  // Where the playhead is over the whole recording: every earlier part, then this one.
  const before = parts.slice(0, index).reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
  const known = parts.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
  const totalMs = known > 0 ? known : length * 1000;
  const elapsedMs = Math.min(totalMs, before + currentTime * 1000);
  const progress = totalMs > 0 ? elapsedMs / totalMs : 0;

  // Read on every use, so a jump always sees the parts and the part playing now.
  const seek = useRef<(offsetMs: number) => void>(() => {});
  seek.current = (offsetMs: number) => {
    const wanted = Math.max(0, offsetMs);
    let at = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const size = parts[i]!.durationMs ?? 0;
      if (wanted < at + size || i === parts.length - 1) {
        const local = Math.max(0, wanted - at) / 1000;
        if (i === index) element.current!.currentTime = local;
        else {
          pendingSeek.current = local;
          setIndex(i);
        }
        start();
        return;
      }
      at += size;
    }
  };
  const seekRef = useRef(registerSeek);
  seekRef.current = registerSeek;
  useEffect(() => {
    seekRef.current?.((offsetMs) => seek.current(offsetMs));
    return () => seekRef.current?.(null);
  }, []);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={playing ? labels.pause : labels.play}
        onClick={() => (playing ? element.current?.pause() : start())}
      >
        {playing ? <Pause size={13} /> : <Play size={13} />}
      </Button>
      <Popover
        onOpenChange={(open) => {
          if (!open) setConfirming(false);
        }}
      >
        <PopoverTrigger
          render={<Button type="button" variant="ghost" size="icon-xs" />}
          aria-label={labels.audioOptions}
        >
          <MoreHorizontal size={13} />
        </PopoverTrigger>
        <PopoverContent>
          <div {...stylex.props(styles.menu)}>
            {stereo ? (
              <div role="group" aria-label={labels.channelLabel} {...stylex.props(styles.row)}>
                {CHANNEL_MIXES.map((entry) => (
                  <Button
                    key={entry}
                    type="button"
                    size="xs"
                    variant={mix === entry ? "secondary" : "ghost"}
                    aria-pressed={mix === entry}
                    onClick={() => {
                      setMix(entry);
                      resume();
                    }}
                  >
                    {entry === "both"
                      ? labels.channelBoth
                      : entry === "me"
                        ? labels.channelMe
                        : labels.channelThem}
                  </Button>
                ))}
              </div>
            ) : null}
            {onRegenerate === undefined ? null : (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy || regenerating === true}
                onClick={onRegenerate}
              >
                {regenerating === true ? labels.regenerating : labels.regenerate}
              </Button>
            )}
            {confirming ? (
              <>
                <span {...stylex.props(styles.muted)}>{labels.deleteConfirm}</span>
                <div {...stylex.props(styles.row)}>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    onClick={() => {
                      setFailed(false);
                      void audio.deleteAll().catch(() => setFailed(true));
                    }}
                  >
                    {labels.deleteAudio}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setConfirming(false)}
                  >
                    {labels.keepAudio}
                  </Button>
                </div>
              </>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirming(true)}
              >
                {labels.deleteAudio}
              </Button>
            )}
            {failed ? (
              <p role="alert" {...stylex.props(styles.error)}>
                {labels.deleteFailed}
              </p>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
      <audio
        ref={element}
        crossOrigin="anonymous"
        preload="metadata"
        src={part.url}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => {
          setLength(event.currentTarget.duration);
          const at = pendingSeek.current;
          pendingSeek.current = null;
          if (at !== null) event.currentTarget.currentTime = at;
        }}
        onError={() => setBroken(true)}
        onEnded={() => {
          setPlaying(false);
          setCurrentTime(0);
          if (index + 1 < parts.length) {
            continuing.current = true;
            setIndex(index + 1);
          } else {
            setIndex(0);
          }
        }}
      />
      {length > 0 || playing ? (
        <span {...stylex.props(styles.clock)}>
          {`${formatClock(elapsedMs)} / ${formatClock(totalMs)}`}
        </span>
      ) : null}
      {peaks.length > 0 ? (
        <Waveform
          peaks={peaks}
          progress={progress}
          label={labels.seekAudio}
          onSeek={(ratio) => seek.current(ratio * totalMs)}
        />
      ) : null}
      {broken ? (
        <p role="status" {...stylex.props(styles.error)}>
          {labels.audioUnavailable}
        </p>
      ) : null}
    </>
  );
}

function Lines({
  attrs,
  limit,
  labels,
  onSeek,
}: {
  attrs: RecordingBlockAttrs;
  limit: number;
  labels: RecordingBlockLabels;
  /** With saved audio, a line's timestamp jumps the player there and plays. */
  onSeek?: (offsetMs: number) => void;
}) {
  return (
    <>
      {attrs.lines.slice(0, limit).map((line, index) => (
        <div key={index} {...stylex.props(styles.line)}>
          <span {...stylex.props(styles.speaker, line.speaker === "me" && styles.mine)}>
            {speakerName(line.speaker, labels)}
          </span>
          <span {...stylex.props(styles.text)}>{line.text}</span>
          <span {...stylex.props(styles.clock)}>
            {onSeek === undefined ? (
              formatClock(line.offsetMs)
            ) : (
              <button
                type="button"
                onClick={() => onSeek(line.offsetMs)}
                {...stylex.props(styles.stamp)}
              >
                {formatClock(line.offsetMs)}
              </button>
            )}
          </span>
        </div>
      ))}
    </>
  );
}

// The head is grabbed by what is only shown. The title and the buttons stay outside, so selecting
// or dragging there never drags the block.
const DRAG_HANDLE = { "data-drag-handle": "" };

function LiveHeader({
  active,
  labels,
  onStop,
  onPause,
  onResume,
}: {
  active: ActiveRecording;
  labels: RecordingBlockLabels;
  onStop?: (() => void) | undefined;
  onPause?: (() => void) | undefined;
  onResume?: (() => void) | undefined;
}) {
  const paused = active.phase === "paused";
  const ticking =
    active.phase === "listening" || (active.phase === "starting" && active.elapsedMs === undefined);
  const now = useNow(ticking);
  // Active time excludes pauses: a paused or draining card shows the frozen elapsed offset, and a
  // resumed card continues from it. Recordings without the offset (older hosts) keep the old clock.
  const elapsed =
    active.elapsedMs !== undefined
      ? active.elapsedMs +
        (active.phase === "listening" && active.resumedAt != null
          ? Math.max(0, now - active.resumedAt)
          : 0)
      : paused
        ? 0
        : Math.max(0, now - active.startedAt);
  const status =
    active.phase === "starting"
      ? labels.starting
      : active.phase === "draining"
        ? labels.finishing
        : active.phase === "paused"
          ? active.kind === "meeting"
            ? labels.pausedMeeting
            : labels.pausedVoice
          : active.kind === "meeting"
            ? labels.liveMeeting
            : labels.liveVoice;
  return (
    <>
      <span {...DRAG_HANDLE} {...stylex.props(styles.clock)}>
        {formatClock(active.baseMs + elapsed)}
      </span>
      {active.phase === "listening" ? (
        <span aria-hidden="true" {...stylex.props(styles.levels)}>
          {[0, 0.3, 0.55, 0.15, 0.4].map((delay) => (
            <span
              key={delay}
              {...stylex.props(styles.level)}
              style={{ animationDelay: `${delay}s` }}
            />
          ))}
        </span>
      ) : null}
      <span {...DRAG_HANDLE} {...stylex.props(styles.meta)}>
        {status}
      </span>
      <span aria-hidden="true" {...DRAG_HANDLE} {...stylex.props(styles.spacer)} />
      {active.phase === "listening" && onPause !== undefined ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={labels.pauseRecording}
          onClick={onPause}
        >
          <Pause size={11} />
          {labels.pauseRecording}
        </Button>
      ) : null}
      {active.phase === "paused" && onResume !== undefined ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={labels.resumeRecording}
          onClick={onResume}
        >
          <Play size={11} />
          {labels.resumeRecording}
        </Button>
      ) : null}
      {onStop === undefined || active.phase === "draining" ? null : (
        <Button type="button" variant="outline" size="xs" style={styles.stop} onClick={onStop}>
          <Square size={11} />
          {labels.stop}
        </Button>
      )}
    </>
  );
}

function RecordingBlockView({ node, selected, updateAttributes, editor }: NodeViewProps) {
  const { host, readOnly } = useContext(RecordingBlockContext);
  const labels = { ...DEFAULT_RECORDING_LABELS, ...host.labels };
  const attrs = recordingAttrs(node.attrs);
  const active = host.active?.recordingId === attrs.recordingId ? host.active : null;
  const [expanded, setExpanded] = useState(false);
  // The host's word, not `editor.isEditable`: that turns true one effect later, with no render.
  const editable = !readOnly;
  const audio = host.audio ?? null;
  const hostParts = audio?.parts;
  const { doc } = editor.state;
  // The other recordings decide which part is whose, so the document is read, not just this node.
  const parts = useMemo(() => {
    if (hostParts === undefined || hostParts.length === 0) return [];
    const owners = assignAudioParts(noteContentSummary(doc).recordings, hostParts);
    return hostParts.filter((part) => owners.get(part.audioId) === attrs.recordingId);
  }, [doc, hostParts, attrs.recordingId]);

  const Icon = attrs.kind === "meeting" ? Users : Mic;
  const fallbackTitle = attrs.kind === "meeting" ? labels.meeting : labels.voice;
  const ready =
    active === null && attrs.lines.length === 0 && attrs.durationMs === 0 && parts.length === 0;
  const hidden = active !== null || expanded ? 0 : Math.max(0, attrs.lines.length - PREVIEW_LINES);
  const speakers = [...new Set(attrs.lines.map((line) => line.speaker))]
    .sort((a, b) => (a === "me" ? -1 : b === "me" ? 1 : 0))
    .map((speaker) => speakerName(speaker, labels));
  const summary = [
    fallbackTitle,
    attrs.kind === "meeting" && speakers.length > 0 ? speakers.join(" + ") : null,
    durationText(attrs.durationMs, attrs.kind),
    attrs.segments > 1 ? labels.segments(attrs.segments) : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  const title = (
    <TitleInput
      value={attrs.title}
      readOnly={!editable}
      placeholder={fallbackTitle}
      label={labels.titleLabel}
      onChange={(next) => updateAttributes({ title: next })}
    />
  );
  const record = editable ? host.onRecord : undefined;
  const expandable = attrs.lines.length > PREVIEW_LINES;
  const summarize = attrs.lines.length > 0 ? host.onSummarize : undefined;
  const actions = expandable || summarize !== undefined || record !== undefined;

  // Regenerating asks the device for a new transcript of the audio this block owns. The lines and
  // the length are written in one step, so a half-written transcript never shows.
  const retranscribe = audio?.retranscribe;
  const canRegenerate = editable && retranscribe !== undefined && parts.length > 0;
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateFailed, setRegenerateFailed] = useState(false);
  const regenerate = () => {
    if (retranscribe === undefined || regenerating) return;
    setRegenerateFailed(false);
    setRegenerating(true);
    void retranscribe(parts.map((part) => part.audioId))
      .then((lines) => {
        const heard = parts.reduce((sum, part) => sum + (part.durationMs ?? 0), 0);
        const last = lines.at(-1)?.offsetMs ?? 0;
        updateAttributes({ lines, durationMs: Math.max(heard, last) });
      })
      .catch(() => setRegenerateFailed(true))
      .finally(() => setRegenerating(false));
  };
  // A clicked timestamp jumps the player; only a finished card with saved audio can.
  const seek = useRef<((offsetMs: number) => void) | null>(null);
  const seekLine =
    active === null && parts.length > 0 ? (ms: number) => seek.current?.(ms) : undefined;

  return (
    <NodeViewWrapper data-recording-block="" data-recording-id={attrs.recordingId}>
      <div
        contentEditable={false}
        data-state={active !== null ? "live" : ready ? "ready" : "finished"}
        {...stylex.props(
          styles.card,
          selected && styles.selected,
          active !== null && active.phase === "paused" && styles.paused,
          active !== null && active.phase !== "paused" && styles.live,
        )}
      >
        <div {...stylex.props(styles.head)}>
          {active === null ? null : (
            <span
              aria-hidden="true"
              {...stylex.props(styles.dot, active.phase === "paused" && styles.dotPaused)}
            />
          )}
          <span aria-hidden="true" {...DRAG_HANDLE} {...stylex.props(styles.icon)}>
            <Icon size={14} />
          </span>
          {title}
          {active !== null ? (
            <LiveHeader
              active={active}
              labels={labels}
              onStop={host.onStop}
              onPause={host.onPause}
              onResume={host.onResume}
            />
          ) : ready ? (
            <>
              <span {...DRAG_HANDLE} {...stylex.props(styles.spacer)} />
              {record === undefined ? null : (
                <>
                  {(["voice", "meeting"] as const).map((kind) => (
                    <Button
                      key={kind}
                      type="button"
                      size="xs"
                      variant={attrs.kind === kind ? "secondary" : "ghost"}
                      aria-pressed={attrs.kind === kind}
                      onClick={() => updateAttributes({ kind })}
                    >
                      {kind === "voice" ? labels.voice : labels.meeting}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    size="xs"
                    onClick={() => record(attrs.kind, attrs.recordingId)}
                  >
                    {labels.startRecording}
                  </Button>
                </>
              )}
            </>
          ) : (
            <>
              {attrs.startedAt === null ? null : (
                <span {...DRAG_HANDLE} {...stylex.props(styles.clock)}>
                  {timeOfDay(attrs.startedAt)}
                </span>
              )}
              <span {...DRAG_HANDLE} {...stylex.props(styles.meta)}>
                {summary}
              </span>
              <span {...DRAG_HANDLE} {...stylex.props(styles.spacer)} />
              {audio === null || parts.length === 0 ? null : (
                <RecordingPlayer
                  parts={parts}
                  audio={audio}
                  busy={(host.active ?? null) !== null}
                  labels={labels}
                  registerSeek={(next) => {
                    seek.current = next;
                  }}
                  {...(canRegenerate ? { onRegenerate: regenerate, regenerating } : {})}
                />
              )}
            </>
          )}
        </div>
        {ready ? null : (
          <div data-recording-transcript="" {...stylex.props(styles.body)}>
            {active !== null && active.silenceWarning != null && active.silenceWarning !== "" ? (
              <p role="status" data-recording-silence="" {...stylex.props(styles.banner)}>
                {active.silenceWarning}
              </p>
            ) : null}
            <Lines
              attrs={attrs}
              limit={attrs.lines.length - hidden}
              labels={labels}
              {...(seekLine === undefined ? {} : { onSeek: seekLine })}
            />
            {active !== null ? (
              active.partial !== null &&
              active.partial !== undefined &&
              active.partial.text !== "" ? (
                // The words being heard right now, shown before they are committed as a line.
                <div data-recording-partial="" {...stylex.props(styles.line)}>
                  <span
                    {...stylex.props(
                      styles.speaker,
                      active.partial.speaker === "me" && styles.mine,
                    )}
                  >
                    {speakerName(active.partial.speaker, labels)}
                  </span>
                  <span {...stylex.props(styles.text, styles.partialText)}>
                    {active.partial.text}
                  </span>
                  <span aria-hidden="true" {...stylex.props(styles.caret)} />
                </div>
              ) : (
                <span {...stylex.props(styles.muted)}>{labels.listening}</span>
              )
            ) : attrs.lines.length === 0 ? (
              <div {...stylex.props(styles.emptyBody)}>
                <span {...stylex.props(styles.muted)}>{labels.noSpeech}</span>
                {canRegenerate ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={regenerating}
                    onClick={regenerate}
                  >
                    {regenerating ? labels.regenerating : labels.regenerate}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {regenerateFailed ? (
              <p role="alert" {...stylex.props(styles.error)}>
                {labels.regenerateFailed}
              </p>
            ) : null}
          </div>
        )}
        {active !== null || ready || !actions ? null : (
          <div data-recording-actions="" {...stylex.props(styles.foot)}>
            {expandable ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-expanded={expanded}
                onClick={() => setExpanded((open) => !open)}
              >
                {expanded ? labels.collapse : labels.showMore(hidden, attrs.segments)}
              </Button>
            ) : null}
            <span {...stylex.props(styles.spacer)} />
            {summarize === undefined ? null : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => summarize(attrs.recordingId)}
              >
                {labels.summarize}
              </Button>
            )}
            {record === undefined ? null : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => record(attrs.kind, attrs.recordingId)}
              >
                {labels.continueRecording}
              </Button>
            )}
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

export const recordingBlockView = ReactNodeViewRenderer(RecordingBlockView);
