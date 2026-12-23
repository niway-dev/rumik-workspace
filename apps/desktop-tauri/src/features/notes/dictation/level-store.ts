import type { RecordingLevels, RecordingLevelStore } from "@rumik/web-ui";

export const NO_LEVELS: RecordingLevels = { me: null, them: null };

const clamp = (level: number | null): number | null =>
  level === null || !Number.isFinite(level) ? null : Math.min(1, Math.max(0, level));

/**
 * The live levels, kept apart from the dictation snapshot: they change several times per second,
 * and only the bars that read them subscribe.
 */
export class LevelStore implements RecordingLevelStore {
  private value: RecordingLevels = NO_LEVELS;
  private readonly listeners = new Set<() => void>();

  getSnapshot = (): RecordingLevels => this.value;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Keeps the reading identity while nothing changed, so a subscriber is not woken for it. */
  set(next: RecordingLevels): void {
    const me = clamp(next.me);
    const them = clamp(next.them);
    if (me === this.value.me && them === this.value.them) return;
    this.value = me === null && them === null ? NO_LEVELS : { me, them };
    for (const listener of this.listeners) listener();
  }

  /** A source that is closed, or no session: both read `null`. */
  reset(): void {
    this.set(NO_LEVELS);
  }
}
