// The "…" of a saved card: every action that is not Continue. Each row appears only
// when it can be done, and the whole button is left out when none can.
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useRef, useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { CHANNEL_MIXES, type ChannelMix } from "./audio-mix";
import type { RecordingAudio, RecordingBlockLabels } from "./recording-block-context";
import { RecordingButton } from "./recording-controls";
import { RecordingIcon } from "./recording-glyphs";

const styles = stylex.create({
  panel: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    fontSize: typeScale.ui,
    gap: "1px",
    lineHeight: 1.4,
    maxWidth: "280px",
    padding: "5px",
  },
  option: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: radii.chip,
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "inherit",
    gap: "10px",
    height: "30px",
    lineHeight: "inherit",
    paddingBlock: 0,
    paddingInline: "8px",
    textAlign: "left",
    width: "100%",
  },
  optionOff: { color: v5.ink3, cursor: "default" },
  danger: { color: v5.danger },
  chosen: { backgroundColor: v5.hov },
  group: { display: "flex", gap: "1px" },
  note: {
    color: v5.ink2,
    fontSize: typeScale.small,
    margin: 0,
    paddingBlock: "4px",
    paddingInline: "8px",
  },
  error: {
    color: v5.danger,
    fontSize: typeScale.small,
    margin: 0,
    paddingBlock: "4px",
    paddingInline: "8px",
  },
});

function Option({
  children,
  onClick,
  disabled = false,
  tone,
  pressed,
}: {
  children: ReactNode;
  onClick(): void;
  disabled?: boolean;
  tone?: "danger";
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-disabled={disabled ? true : undefined}
      onClick={disabled ? undefined : onClick}
      {...stylex.props(
        styles.option,
        tone === "danger" && styles.danger,
        pressed === true && styles.chosen,
        disabled && styles.optionOff,
      )}
    >
      {children}
    </button>
  );
}

export type MoreMenuProps = {
  labels: RecordingBlockLabels;
  /** The stereo channel choice; absent when the audio has one channel or none. */
  channels?: { mix: ChannelMix; onChange(mix: ChannelMix): void };
  /** Asks the host to summarize this recording; absent when it cannot. */
  summarize?: { onRun(): void };
  regenerate?: { busy: boolean; running: boolean; onRun(): void };
  /** Copies where this recording's audio is stored; absent when it has none. */
  copyPath?: { onRun(): Promise<void> };
  /** The note's saved audio, for deleting it. */
  audio?: RecordingAudio | null;
  /** A session writes into this note: its audio cannot be deleted now. */
  recordingNow: boolean;
};

/** Whether the menu has anything to offer, so the card can leave the button out. */
export const hasMoreMenu = ({
  channels,
  summarize,
  regenerate,
  copyPath,
  audio,
}: MoreMenuProps): boolean =>
  channels !== undefined ||
  summarize !== undefined ||
  regenerate !== undefined ||
  copyPath !== undefined ||
  (audio != null && audio.parts.length > 0);

export function MoreMenu(props: MoreMenuProps) {
  const { labels, channels, summarize, regenerate, copyPath, audio, recordingNow } = props;
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pathCopy, setPathCopy] = useState<"copied" | "failed" | null>(null);
  const openings = useRef(0);
  if (!hasMoreMenu(props)) return null;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) return;
        openings.current += 1;
        setConfirming(false);
        setPathCopy(null);
      }}
    >
      <PopoverTrigger
        render={
          <RecordingButton
            name={labels.more}
            tip={labels.more}
            icon={<RecordingIcon name="more" size={14} weight={2.2} />}
            square={34}
          />
        }
      />
      <PopoverContent align="end" aria-label={labels.more} style={styles.panel}>
        {channels === undefined ? null : (
          <div role="group" aria-label={labels.channelLabel} {...stylex.props(styles.group)}>
            {CHANNEL_MIXES.map((entry) => (
              <Option
                key={entry}
                pressed={channels.mix === entry}
                onClick={() => channels.onChange(entry)}
              >
                {entry === "both"
                  ? labels.channelBoth
                  : entry === "me"
                    ? labels.channelMe
                    : labels.channelThem}
              </Option>
            ))}
          </div>
        )}
        {summarize === undefined ? null : (
          <Option
            onClick={() => {
              setOpen(false);
              summarize.onRun();
            }}
          >
            {labels.summarize}
          </Option>
        )}
        {regenerate === undefined ? null : (
          <Option disabled={regenerate.busy || regenerate.running} onClick={regenerate.onRun}>
            {regenerate.running ? labels.regenerating : labels.regenerate}
          </Option>
        )}
        {copyPath === undefined ? null : (
          <Option
            onClick={() => {
              const opening = openings.current;
              const finish = (result: "copied" | "failed") => {
                if (openings.current === opening) setPathCopy(result);
              };
              void copyPath.onRun().then(
                () => finish("copied"),
                () => finish("failed"),
              );
            }}
          >
            <span aria-live="polite">
              {pathCopy === "copied" ? labels.audioPathCopied : labels.copyAudioPath}
            </span>
          </Option>
        )}
        {pathCopy === "failed" ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {labels.audioPathFailed}
          </p>
        ) : null}
        {audio == null || audio.parts.length === 0 ? null : confirming ? (
          <>
            <p {...stylex.props(styles.note)}>{labels.deleteConfirm}</p>
            <Option
              tone="danger"
              onClick={() => {
                setFailed(false);
                void audio.deleteAll().catch(() => setFailed(true));
              }}
            >
              {labels.deleteAudio}
            </Option>
            <Option onClick={() => setConfirming(false)}>{labels.keepAudio}</Option>
          </>
        ) : (
          <Option disabled={recordingNow} onClick={() => setConfirming(true)}>
            {labels.deleteAudio}
          </Option>
        )}
        {failed ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {labels.deleteFailed}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
