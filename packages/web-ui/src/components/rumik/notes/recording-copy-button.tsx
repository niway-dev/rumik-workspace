// Copies the whole transcript of a saved card, the collapsed lines included.
import * as stylex from "@stylexjs/stylex";
import type { RecordingKind, RecordingLine } from "@rumik/markdown";
import { useEffect, useState } from "react";
import type { RecordingBlockLabels } from "./recording-block-context";
import { speakerName } from "./recording-card-body";
import { RecordingButton } from "./recording-controls";
import { RecordingIcon } from "./recording-glyphs";
import { transcriptText } from "./recording-model";

/** How long the button says what happened before it offers the copy again. */
const RESULT_MS = 2000;

const styles = stylex.create({
  announce: {
    clip: "rect(0 0 0 0)",
    height: "1px",
    overflow: "hidden",
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
});

export function CopyTranscriptButton({
  kind,
  lines,
  labels,
}: {
  kind: RecordingKind;
  lines: readonly RecordingLine[];
  labels: RecordingBlockLabels;
}) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (result === null) return;
    const timer = setTimeout(() => setResult(null), RESULT_MS);
    return () => clearTimeout(timer);
  }, [result]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        transcriptText(kind, lines, (speaker) => speakerName(speaker, labels)),
      );
      setResult("copied");
    } catch {
      // No clipboard (an insecure page) or the write was refused.
      setResult("failed");
    }
  };
  const said = result === null ? "" : result === "copied" ? labels.copied : labels.copyFailed;
  return (
    <>
      <RecordingButton
        name={labels.copyTranscript}
        tip={said === "" ? labels.copyTranscript : said}
        icon={
          <RecordingIcon
            name={result === "copied" ? "check" : result === "failed" ? "warn" : "copy"}
            size={14}
          />
        }
        square={34}
        onClick={() => void copy()}
      />
      <span role="status" {...stylex.props(styles.announce)}>
        {said}
      </span>
    </>
  );
}
