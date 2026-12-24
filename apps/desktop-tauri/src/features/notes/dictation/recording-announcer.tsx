import { useCallback, useEffect, useRef, useState } from "react";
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
  const silent = useDictationSelector((snapshot) => snapshot.silence !== null);
  const silenceStopAt = useDictationSelector((snapshot) => snapshot.silence?.stopAt ?? null);
  const pauseStopAt = useDictationSelector((snapshot) => snapshot.pauseStopAt);
  const [message, setMessage] = useState({ id: 0, text: "" });
  // A new id draws a new element, so the same warning is read again the second time.
  const say = useCallback(
    (text: string) => setMessage((previous) => ({ id: previous.id + 1, text })),
    [],
  );
  const last = useRef<"off" | "recording" | "paused">("off");

  useEffect(() => {
    if (phase === "starting" || phase === "draining") return;
    const next = phase === "listening" ? "recording" : phase === "paused" ? "paused" : "off";
    const before = last.current;
    last.current = next;
    if (next === before) return;
    if (next === "off") say(t("stopped"));
    else if (next === "paused") say(t("paused"));
    else say(before === "paused" ? t("resumed") : t("started"));
  }, [phase, say, t]);

  // Every event recomputes the stop time by some milliseconds: only a warning that begins is said.
  const warned = useRef<"no" | "stays" | "stops">("no");
  useEffect(() => {
    const before = warned.current;
    warned.current = !silent ? "no" : silenceStopAt === null ? "stays" : "stops";
    if (!silent || warned.current === before) return;
    say(
      silenceStopAt === null
        ? t("silenceNoStop")
        : t("silence", { minutes: minutesUntil(silenceStopAt) }),
    );
  }, [silent, silenceStopAt, say, t]);

  const stopAt = silenceStopAt ?? pauseStopAt;
  const reason = silenceStopAt !== null ? "silence" : pauseStopAt !== null ? "pause" : null;
  // The same recomputing would say the last minute twice: it is said once for each wait.
  const lastMinuteOf = useRef<typeof reason>(null);
  useEffect(() => {
    if (lastMinuteOf.current !== reason) lastMinuteOf.current = null;
    if (stopAt === null || lastMinuteOf.current !== null) return;
    const wait = stopAt - Date.now() - MINUTE_MS;
    // Less than a minute was left when it was warned: that warning already said so.
    if (wait <= 0) return;
    const id = window.setTimeout(() => {
      lastMinuteOf.current = reason;
      say(t("lastMinute"));
    }, wait);
    return () => window.clearTimeout(id);
  }, [reason, stopAt, say, t]);

  return (
    <p aria-live="polite" data-recording-announcer="" {...stylex.props(styles.hidden)}>
      {message.text === "" ? null : <span key={message.id}>{message.text}</span>}
    </p>
  );
}

function minutesUntil(at: number): number {
  return Math.max(1, Math.round((at - Date.now()) / MINUTE_MS));
}
