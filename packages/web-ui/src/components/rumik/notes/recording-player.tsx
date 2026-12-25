// Playback of the saved audio of one recording: the hook that owns the `<audio>` element and the
// row that shows it, with one piece of track per saved part, sized by its length.
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { hasAudioContext, useChannelMix, type ChannelMix } from "./audio-mix";
import type { RecordingAudioPart, RecordingBlockLabels } from "./recording-block-context";
import { RecordingButton } from "./recording-controls";
import { RecordingIcon } from "./recording-glyphs";
import { formatClock } from "./recording-model";

/** How far an arrow key moves the playhead. */
const SEEK_STEP_MS = 5000;

const styles = stylex.create({
  row: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.small,
    gap: "10px",
    paddingBlock: "9px",
    paddingInline: "10px 14px",
  },
  time: { fontFamily: v5.fontMono, fontVariantNumeric: "tabular-nums" },
  track: {
    alignItems: "center",
    cursor: "pointer",
    display: "flex",
    flex: "1 1 0",
    gap: "3px",
    height: "20px",
    minWidth: 0,
    outlineColor: v5.ink2,
    outlineOffset: "2px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
  },
  piece: {
    backgroundColor: v5.line2,
    borderRadius: "2px",
    height: "4px",
    overflow: "hidden",
    position: "relative",
  },
  fill: {
    backgroundColor: v5.ink,
    bottom: 0,
    left: 0,
    position: "absolute",
    top: 0,
  },
  fillWidth: (percent: number) => ({ width: `${percent}%` }),
  pieceWidth: (percent: number) => ({ flexBasis: "auto", flexShrink: 1, width: `${percent}%` }),
  error: { color: v5.danger, fontSize: typeScale.small, margin: 0, paddingInline: "14px" },
});

export type RecordingPlayback = {
  /** The hidden `<audio>` element; render it once, anywhere in the card. */
  element: ReactNode;
  playing: boolean;
  broken: boolean;
  elapsedMs: number;
  totalMs: number;
  /** The length of each saved part, in order, for the pieces of the track. */
  pieces: number[];
  toggle(): void;
  /** Jumps to a time of the whole recording and plays from there. */
  seek(offsetMs: number): void;
  stereo: boolean;
  mix: ChannelMix;
  setMix(mix: ChannelMix): void;
};

/**
 * Plays the saved parts of a recording as one: when a part ends the next one goes on, and a jump
 * into a later part loads it first. With no parts it does nothing and reports a still player.
 */
export function useRecordingPlayback(parts: readonly RecordingAudioPart[]): RecordingPlayback {
  const element = useRef<HTMLAudioElement>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [broken, setBroken] = useState(false);
  const [mix, setMix] = useState<ChannelMix>("both");
  const [currentTime, setCurrentTime] = useState(0);
  const [length, setLength] = useState(0);
  const stereo = parts.some((part) => part.stereo) && hasAudioContext();
  const resume = useChannelMix(element, stereo, mix);
  const part = parts[Math.min(index, parts.length - 1)];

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

  const before = parts.slice(0, index).reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
  const known = parts.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
  const totalMs = known > 0 ? known : length * 1000;
  const elapsedMs = Math.min(totalMs, before + currentTime * 1000);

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

  return {
    element:
      part === undefined ? null : (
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
      ),
    playing,
    broken,
    elapsedMs,
    totalMs,
    pieces: parts.map((entry) => entry.durationMs ?? 0),
    toggle: () => (playing ? element.current?.pause() : start()),
    seek: (offsetMs) => seek.current(offsetMs),
    stereo,
    mix,
    setMix: (next) => {
      setMix(next);
      resume();
    },
  };
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The row under the head of a saved card: play, where it is, the track and the whole length. */
export function PlayerRow({
  player,
  labels,
}: {
  player: RecordingPlayback;
  labels: RecordingBlockLabels;
}) {
  const { totalMs, elapsedMs, playing } = player;
  const sum = player.pieces.reduce((all, size) => all + size, 0);
  // Without lengths the parts count the same, so the track still shows how many there are.
  const sizes = sum > 0 ? player.pieces : player.pieces.map(() => 1);
  const whole = sizes.reduce((all, size) => all + size, 0) || 1;
  let passed = 0;
  const pieces = sizes.map((size) => {
    const fill = sum > 0 && size > 0 ? clamp(((elapsedMs - passed) / size) * 100, 0, 100) : 0;
    passed += size;
    return { width: (size / whole) * 100, fill };
  });
  const jump = (event: MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || totalMs === 0) return;
    player.seek(clamp((event.clientX - box.left) / box.width, 0, 1) * totalMs);
  };
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const to =
      event.key === "ArrowRight" || event.key === "ArrowUp"
        ? elapsedMs + SEEK_STEP_MS
        : event.key === "ArrowLeft" || event.key === "ArrowDown"
          ? elapsedMs - SEEK_STEP_MS
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? totalMs
              : null;
    if (to === null || totalMs === 0) return;
    event.preventDefault();
    player.seek(clamp(to, 0, totalMs));
  };
  return (
    <>
      <div data-recording-player="" {...stylex.props(styles.row)}>
        <RecordingButton
          name={playing ? labels.pause : labels.play}
          tip={playing ? labels.pause : labels.play}
          icon={<RecordingIcon name={playing ? "pause" : "play"} size={12} />}
          square={32}
          onClick={player.toggle}
        />
        <span {...stylex.props(styles.time)}>{formatClock(elapsedMs)}</span>
        <div
          role="slider"
          tabIndex={0}
          aria-label={labels.seekAudio}
          aria-valuemin={0}
          aria-valuemax={Math.round(totalMs / 1000)}
          aria-valuenow={Math.round(elapsedMs / 1000)}
          aria-valuetext={`${formatClock(elapsedMs)} / ${formatClock(totalMs)}`}
          onClick={jump}
          onKeyDown={step}
          {...stylex.props(styles.track)}
        >
          {pieces.map((piece, index) => (
            <span key={index} {...stylex.props(styles.piece, styles.pieceWidth(piece.width))}>
              <i {...stylex.props(styles.fill, styles.fillWidth(piece.fill))} />
            </span>
          ))}
        </div>
        <span {...stylex.props(styles.time)}>{formatClock(totalMs)}</span>
      </div>
      {player.broken ? (
        <p role="status" {...stylex.props(styles.error)}>
          {labels.audioUnavailable}
        </p>
      ) : null}
    </>
  );
}
