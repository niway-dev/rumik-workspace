import { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { useDictationSelector } from "./dictation-provider";

const styles = stylex.create({
  hidden: {
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
});

const MINUTE_MS = 60_000;

/**
 * Tells a screen reader what the pill and the card show: a recording started, paused, resumed or
 * stopped, and that it is about to stop by itself. It is always mounted, because a live region that
 * appears together with its text is often not read, and it speaks once per change: the countdowns
 * on screen tick every second and stay silent.
 */
export function RecordingAnnouncer() {
  const t = useTranslations("dictation.announce");
  const phase = useDictationSelector((snapshot) => snapshot.phase);
  const silenceStopAt = useDictationSelector((snapshot) => snapshot.silence?.stopAt ?? null);
  const pauseStopAt = useDictationSelector((snapshot) => snapshot.pauseStopAt);
  const [text, setText] = useState("");
  const last = useRef<"off" | "recording" | "paused">("off");

  useEffect(() => {
    // `starting` and `draining` are steps of the state before and after them.
    if (phase === "starting" || phase === "draining") return;
    const next = phase === "listening" ? "recording" : phase === "paused" ? "paused" : "off";
    const before = last.current;
    last.current = next;
    if (next === before) return;
    if (next === "off") setText(t("stopped"));
    else if (next === "paused") setText(t("paused"));
    else setText(before === "paused" ? t("resumed") : t("started"));
  }, [phase, t]);

  useEffect(() => {
    if (silenceStopAt === null) return;
    setText(t("silence", { minutes: minutesUntil(silenceStopAt) }));
  }, [silenceStopAt, t]);

  const stopAt = silenceStopAt ?? pauseStopAt;
  useEffect(() => {
    if (stopAt === null) return;
    const wait = stopAt - Date.now() - MINUTE_MS;
    // Less than a minute was left when it was warned: that warning already said so.
    if (wait <= 0) return;
    const id = window.setTimeout(() => setText(t("lastMinute")), wait);
    return () => window.clearTimeout(id);
  }, [stopAt, t]);

  return (
    <p aria-live="polite" data-recording-announcer="" {...stylex.props(styles.hidden)}>
      {text}
    </p>
  );
}

function minutesUntil(at: number): number {
  return Math.max(1, Math.round((at - Date.now()) / MINUTE_MS));
}
