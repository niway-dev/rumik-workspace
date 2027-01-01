import { useCallback, useEffect, useState } from "react";
import { civilDateInZone, leaseMinutesLeft } from "@rumik/domain/views";

export type Clock = {
  /** The instant of the last change worth drawing; it is not the current time. */
  nowMs: number;
  /** Today's civil date in the viewer's zone. */
  today: string;
};

type Reading = Clock & { leaseKey: string; zone: string };

/**
 * The day a screen draws, kept fresh without scheduling local midnight: it re-reads the clock every
 * 60 seconds and when the page becomes visible or the window gains focus, so a zone whose midnight
 * does not exist on a DST day, or a laptop waking from sleep, is right within a minute. It re-renders
 * only when the date, or the minutes left on a lease (`leaseExpiries`), changed.
 */
export function useClock(zone: string, leaseExpiries: readonly number[], enabled = true): Clock {
  const expiriesKey = leaseExpiries.join(",");
  const read = useCallback((): Reading => {
    const nowMs = Date.now();
    return {
      nowMs,
      today: civilDateInZone(nowMs, zone),
      zone,
      leaseKey: leaseExpiries.map((expiresAt) => leaseMinutesLeft(expiresAt, nowMs) ?? 0).join(","),
    };
    // `expiriesKey` stands for `leaseExpiries`: a new array with the same values reads the same.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [zone, expiriesKey]);

  const [reading, setReading] = useState<Reading>(read);
  const tick = useCallback(() => {
    setReading((previous) => {
      const next = read();
      return next.zone === previous.zone &&
        next.today === previous.today &&
        next.leaseKey === previous.leaseKey
        ? previous
        : next;
    });
  }, [read]);

  useEffect(() => {
    if (!enabled) return;
    tick();
    const interval = setInterval(tick, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", tick);
    };
  }, [enabled, tick]);

  // A new zone must not draw one render of the old zone's day before the effect re-reads.
  return reading.zone === zone ? reading : read();
}
