import * as stylex from "@stylexjs/stylex";
import type { RecordingKind, RecordingLine } from "@rumik/markdown";
import { useEffect, useState } from "react";
import type { RecordingBlockLabels } from "./recording-block-context";
import { speakerName } from "./recording-card-body";
import { RecordingButton } from "./recording-controls";
import { RecordingIcon } from "./recording-glyphs";
import { transcriptText } from "./recording-model";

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
  const [result, setResult] = useState<{ status: "copied" | "failed"; press: number } | null>(null);
  useEffect(() => {
    if (result === null) return;
    const timer = setTimeout(() => setResult(null), RESULT_MS);
    return () => clearTimeout(timer);
  }, [result]);

  // A new object per press: a repeat restarts the timer and is announced again.
  const finish = (status: "copied" | "failed") =>
    setResult((last) => ({ status, press: (last?.press ?? 0) + 1 }));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        transcriptText(kind, lines, (speaker) => speakerName(speaker, labels)),
      );
      finish("copied");
    } catch {
      finish("failed");
    }
  };
  const said =
    result === null ? "" : result.status === "copied" ? labels.copied : labels.copyFailed;
  return (
    <>
      <RecordingButton
        name={labels.copyTranscript}
        tip={said === "" ? labels.copyTranscript : said}
        icon={
          <RecordingIcon
            name={result === null ? "copy" : result.status === "copied" ? "check" : "warn"}
            size={14}
          />
        }
        square={34}
        onClick={() => void copy()}
      />
      <span role="status" {...stylex.props(styles.announce)}>
        <span key={result?.press}>{said}</span>
      </span>
    </>
  );
}
