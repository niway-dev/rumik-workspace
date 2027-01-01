import * as stylex from "@stylexjs/stylex";
import { recordingAttrs } from "@rumik/markdown";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
  type NodeViewRenderer,
} from "@tiptap/react";
import { useContext, useMemo, useState } from "react";
import {
  DEFAULT_RECORDING_LABELS,
  RecordingBlockContext,
  type RecordingBlockHost,
  type RecordingBlockLabels,
  type RecordingAudioPart,
} from "./recording-block-context";
import { CardBody, EmptyTranscript, ExpandLines } from "./recording-card-body";
import { CardHeader, TitleInput } from "./recording-card-header";
import {
  cardPhase,
  currentLineIndex,
  dayStamp,
  liveElapsedMs,
  shortDate,
  useNow,
} from "./recording-card-model";
import { PausedClosing, SavedFooter, SilenceWarning } from "./recording-card-notices";
import { LiveControls, RecordingButton } from "./recording-controls";
import { CopyTranscriptButton } from "./recording-copy-button";
import { MoreMenu } from "./recording-more-menu";
import { PlayerRow, useRecordingPlayback } from "./recording-player";
import { RecordingIcon } from "./recording-glyphs";
import { assignAudioParts, formatClock, noteContentSummary } from "./recording-model";

/** Lines a finished recording shows before it collapses the rest. */
const PREVIEW_LINES = 4;

const styles = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    containerType: "inline-size",
    fontFamily: v5.fontUi,
    fontSize: typeScale.ui,
    lineHeight: 1.4,
    marginBlock: "10px",
    position: "relative",
    textAlign: "left",
    whiteSpace: "normal",
    width: "100%",
  },
  recording: { borderColor: `color-mix(in srgb, ${v5.danger} 50%, transparent)` },
  paused: { borderColor: v5.dline },
  // A ring, not a border: the live card paints its own red border, which used to hide the selection.
  selected: {
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
  },
  controls: { display: "flex", gap: "6px" },
  error: {
    color: v5.danger,
    fontSize: typeScale.small,
    margin: 0,
    paddingBlock: "4px",
    paddingInline: "14px",
  },
});

/** The earliest day this device drops a part by itself, or null when every part is kept. */
function earliestExpiry(parts: readonly RecordingAudioPart[]): number | null {
  const dates = parts.flatMap((part) => (part.expiresAt == null ? [] : [part.expiresAt]));
  return dates.length === 0 ? null : Math.min(...dates);
}

function audioNote(parts: readonly RecordingAudioPart[], labels: RecordingBlockLabels): string {
  if (parts.length === 0) return "";
  const until = earliestExpiry(parts);
  return until === null ? labels.audioKept : labels.audioUntil(shortDate(until, labels.locale));
}

function RecordingBlockView({ node, selected, updateAttributes, editor }: NodeViewProps) {
  const { host, readOnly } = useContext(RecordingBlockContext);
  const labels: RecordingBlockLabels = { ...DEFAULT_RECORDING_LABELS, ...host.labels };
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

  const meeting = (active?.kind ?? attrs.kind) === "meeting";
  const fallbackTitle = attrs.kind === "meeting" ? labels.meeting : labels.voice;
  const ready =
    active === null && attrs.lines.length === 0 && attrs.durationMs === 0 && parts.length === 0;
  const phase = cardPhase(active, ready);
  const recording = phase === "recording";
  const silence = recording ? (active?.silence ?? null) : null;
  const pauseStopAt = phase === "paused" ? (active?.pauseStopAt ?? null) : null;
  // Only a card that counts something down or up needs the second hand.
  const now = useNow(recording || pauseStopAt !== null);

  const player = useRecordingPlayback(parts);
  const hidden = active !== null || expanded ? 0 : Math.max(0, attrs.lines.length - PREVIEW_LINES);
  const record = editable ? host.onRecord : undefined;
  const summarize = attrs.lines.length > 0 ? host.onSummarize : undefined;

  // Regenerating asks the device for a new transcript of the audio this block owns. The lines and
  // the length are written in one step, so a half-written transcript never shows.
  const retranscribe = audio?.retranscribe;
  const canRegenerate = editable && retranscribe !== undefined && parts.length > 0;
  const copyPaths = audio?.copyPaths;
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

  const title = (
    <TitleInput
      value={attrs.title}
      readOnly={!editable}
      placeholder={fallbackTitle}
      label={labels.titleLabel}
      onChange={(next) => updateAttributes({ title: next })}
    />
  );

  // What a finished card may say of itself: it is only "Saved" where this note can hold a recording.
  const vouches = editable && (host.onRecord !== undefined || audio !== null);
  const clock =
    active === null ? formatClock(attrs.durationMs) : formatClock(liveElapsedMs(active, now));
  const word = {
    ready: "",
    recording: labels.recording,
    paused: labels.paused,
    starting: labels.starting,
    finishing: labels.finishing,
    finished: vouches ? labels.saved : fallbackTitle,
  }[phase];
  const when = attrs.startedAt === null ? null : dayStamp(attrs.startedAt, now, labels);
  const detail =
    phase === "starting"
      ? meeting
        ? labels.openingMeeting
        : labels.openingMic
      : phase === "finishing"
        ? labels.writingLast
        : phase === "finished"
          ? [vouches ? fallbackTitle : null, when].filter((part) => part !== null).join(" · ")
          : "";

  const menu = (
    <MoreMenu
      labels={labels}
      recordingNow={host.active != null}
      audio={audio}
      {...(player.stereo ? { channels: { mix: player.mix, onChange: player.setMix } } : {})}
      {...(summarize === undefined
        ? {}
        : { summarize: { onRun: () => summarize(attrs.recordingId) } })}
      {...(canRegenerate && attrs.lines.length > 0
        ? {
            regenerate: {
              busy: host.active != null,
              running: regenerating,
              onRun: regenerate,
            },
          }
        : {})}
      {...(copyPaths === undefined || parts.length === 0
        ? {}
        : { copyPath: { onRun: () => copyPaths(parts.map((part) => part.audioId)) } })}
    />
  );
  const controls =
    phase === "ready" ? (
      record === undefined ? null : (
        <div {...stylex.props(styles.controls)}>
          {(["voice", "meeting"] as const).map((kind) => (
            <RecordingButton
              key={kind}
              name={kind === "voice" ? labels.voice : labels.meeting}
              words={[kind === "voice" ? labels.voice : labels.meeting]}
              pressed={attrs.kind === kind}
              onClick={() => updateAttributes({ kind })}
            />
          ))}
          <RecordingButton
            name={labels.startRecording}
            variant="solid"
            onClick={() => record(attrs.kind, attrs.recordingId)}
          >
            {labels.startRecording}
          </RecordingButton>
        </div>
      )
    ) : phase === "finished" ? (
      <div {...stylex.props(styles.controls)}>
        {record === undefined ? null : (
          <RecordingButton
            name={labels.continueRecording}
            tip={labels.tipResume}
            icon={<RecordingIcon name="play" size={12} />}
            words={[labels.continueRecording]}
            onClick={() => record(attrs.kind, attrs.recordingId)}
          />
        )}
        {attrs.lines.length === 0 ? null : (
          <CopyTranscriptButton kind={attrs.kind} lines={attrs.lines} labels={labels} />
        )}
        {menu}
      </div>
    ) : (
      <LiveControls
        phase={phase}
        meeting={meeting}
        micMuted={active?.micMuted === true}
        labels={labels}
        host={host satisfies RecordingBlockHost}
      />
    );

  const partial =
    active?.partial != null &&
    active.partial.text !== "" &&
    (phase === "recording" || phase === "finishing")
      ? {
          speaker: active.partial.speaker,
          text: active.partial.text,
          clock: active.partial.atMs == null ? clock : formatClock(active.partial.atMs),
          caret: phase === "recording",
        }
      : null;
  const hint =
    phase === "starting" ? labels.speakHint : recording && partial === null ? labels.listening : "";
  const showLines = attrs.lines.slice(0, attrs.lines.length - hidden);
  const hasBody =
    attrs.lines.length > 0 || phase === "recording" || phase === "starting" || phase === "finished";
  const playing = parts.length > 0 && phase === "finished";
  const lit =
    playing && (player.playing || player.elapsedMs > 0)
      ? currentLineIndex(attrs.lines, player.elapsedMs)
      : -1;
  const note = phase === "finished" ? audioNote(parts, labels) : "";
  const expandable = attrs.lines.length > PREVIEW_LINES;

  return (
    <NodeViewWrapper data-recording-block="" data-recording-id={attrs.recordingId}>
      <div
        contentEditable={false}
        data-state={active !== null ? "live" : ready ? "ready" : "finished"}
        data-phase={phase}
        {...stylex.props(
          styles.card,
          recording && styles.recording,
          phase === "paused" && styles.paused,
          selected && styles.selected,
        )}
      >
        <CardHeader
          title={title}
          phase={phase}
          word={word}
          saved={vouches}
          meeting={meeting}
          clock={clock}
          active={active}
          labels={labels}
          detail={detail}
          silent={silence !== null}
          controls={controls}
        />
        {silence === null ? null : (
          <SilenceWarning
            silence={silence}
            now={now}
            labels={labels}
            onKeep={host.onKeepRecording}
          />
        )}
        {playing ? <PlayerRow player={player} labels={labels} /> : null}
        {player.element}
        {hasBody && phase !== "ready" ? (
          <CardBody
            lines={showLines}
            pauses={attrs.pauses}
            labels={labels}
            partial={partial}
            hint={hint}
            litIndex={lit}
            onSeek={playing ? player.seek : undefined}
          >
            {phase === "finished" && attrs.lines.length === 0 ? (
              <EmptyTranscript>
                <span>{labels.noSpeech}</span>
                {canRegenerate ? (
                  <RecordingButton
                    name={regenerating ? labels.regenerating : labels.regenerate}
                    disabled={regenerating}
                    onClick={regenerate}
                  >
                    {regenerating ? labels.regenerating : labels.regenerate}
                  </RecordingButton>
                ) : null}
              </EmptyTranscript>
            ) : null}
            {expandable && active === null ? (
              <ExpandLines
                expanded={expanded}
                label={expanded ? labels.collapse : labels.showMore(hidden)}
                onToggle={() => setExpanded((open) => !open)}
              />
            ) : null}
            {regenerateFailed ? (
              <p role="alert" {...stylex.props(styles.error)}>
                {labels.regenerateFailed}
              </p>
            ) : null}
          </CardBody>
        ) : null}
        {phase === "paused" ? (
          <PausedClosing clock={clock} stopAt={pauseStopAt} now={now} labels={labels} />
        ) : null}
        {phase === "finished" && note !== "" ? <SavedFooter note={note} /> : null}
      </div>
    </NodeViewWrapper>
  );
}

/** The events the editor takes from its blocks that a transcript needs for its own text. */
const TEXT_EVENTS = new Set(["mousedown", "copy", "cut"]);

function inTranscript(target: EventTarget | null): boolean {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return element?.closest("[data-recording-transcript]") != null;
}

const renderRecordingBlock = ReactNodeViewRenderer(RecordingBlockView);

/**
 * The block's view, with the transcript's text left to the browser so its words select and copy like
 * any text. The editor would otherwise turn a press into a selection of the whole block, and then
 * read a selection inside the block the same way. The rest of the card still selects the block.
 */
export const recordingBlockView: NodeViewRenderer = (props) => {
  const view = renderRecordingBlock(props);
  const stopEvent = view.stopEvent?.bind(view);
  const ignoreMutation = view.ignoreMutation?.bind(view);
  view.stopEvent = (event) =>
    (TEXT_EVENTS.has(event.type) && inTranscript(event.target)) || (stopEvent?.(event) ?? false);
  view.ignoreMutation = (mutation) =>
    (mutation.type === "selection" &&
      inTranscript(mutation.target.ownerDocument?.getSelection()?.anchorNode ?? null)) ||
    (ignoreMutation?.(mutation) ?? false);
  return view;
};
