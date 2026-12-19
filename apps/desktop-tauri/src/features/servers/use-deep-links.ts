import { useEffect, useRef } from "react";
import { commands, events } from "@/bindings";

/** Where raw `rumik://` URLs come from: the Rust relay in the app, a fake in tests. */
export interface DeepLinkSource {
  /** Subscribes to URLs received while the app runs; resolves to the unsubscribe function. */
  listen(handler: (url: string) => void): Promise<() => void>;
  /** URLs received before the first `listen` (a cold launch from a browser redirect). */
  takePending(): Promise<string[]>;
}

export const tauriDeepLinkSource: DeepLinkSource = {
  listen: (handler) => events.deepLinkReceived.listen((event) => handler(event.payload.url)),
  takePending: () => commands.deepLinkTakePending(),
};

/**
 * Rust parks a URL and then emits it, so a link can reach the listener just after the drain took it
 * from the inbox. For this long after the drain the same URL is still treated as that one delivery.
 */
export const DEEP_LINK_DRAIN_GRACE_MS = 1500;

/**
 * Feeds every `rumik://` URL to `onUrl`. Listens first, then drains what arrived earlier, so
 * nothing is lost between the two; a URL seen on both paths while draining is handled a single
 * time, and every event after that is handled as it arrives.
 */
export function useDeepLinks(
  onUrl: (url: string) => void,
  source: DeepLinkSource = tauriDeepLinkSource,
): void {
  const handler = useRef(onUrl);
  handler.current = onUrl;

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    const seen = new Set<string>();
    let drainedAt: number | null = null;
    const deliver = (url: string) => {
      if (!active) return;
      const inGrace = drainedAt === null || Date.now() - drainedAt < DEEP_LINK_DRAIN_GRACE_MS;
      if (inGrace) {
        if (seen.has(url)) return;
        seen.add(url);
      } else if (seen.size > 0) {
        seen.clear();
      }
      handler.current(url);
    };

    void (async () => {
      try {
        const stop = await source.listen(deliver);
        if (active) unlisten = stop;
        else stop();
        for (const url of await source.takePending()) deliver(url);
      } catch (error: unknown) {
        console.error("[deep-link] failed to listen for rumik:// links", error);
      } finally {
        // After the grace period a repeat is a new event and is delivered. A press repeated inside
        // the grace is treated as the same delivery (see `docs/features/notes.md`).
        drainedAt = Date.now();
      }
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, [source]);
}
