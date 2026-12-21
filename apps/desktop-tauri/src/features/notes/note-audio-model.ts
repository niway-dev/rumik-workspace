/** The largest value a stored peak takes (`0..=127`, one per 20 ms). */
export const PEAK_MAX = 127;
/** Bars drawn at most: a long recording is reduced to this many buckets. */
export const MAX_BARS = 600;

/** A webview on Windows or Android cannot use a custom scheme as written: it maps to http. */
export function usesHttpAudioScheme(userAgent: string): boolean {
  return /windows|android/i.test(userAgent);
}

/**
 * The URL an `<audio>` element plays a saved part from. It carries the audio id only: the Rust
 * protocol handler resolves the file, so no filesystem path ever reaches the DOM.
 */
export function noteAudioUrl(
  audioId: string,
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): string {
  const id = encodeURIComponent(audioId);
  return usesHttpAudioScheme(userAgent)
    ? `http://rumik-audio.localhost/${id}`
    : `rumik-audio://localhost/${id}`;
}

/** Reduces peaks to at most `maxBars` heights in `0..=1`, taking the maximum of each bucket. */
export function bucketPeaks(peaks: readonly number[], maxBars: number = MAX_BARS): number[] {
  const bars = Math.min(peaks.length, maxBars);
  const heights: number[] = [];
  for (let bar = 0; bar < bars; bar += 1) {
    const from = Math.floor((bar * peaks.length) / bars);
    const to = Math.max(from + 1, Math.floor(((bar + 1) * peaks.length) / bars));
    let max = 0;
    for (let index = from; index < to; index += 1) max = Math.max(max, peaks[index] ?? 0);
    heights.push(Math.min(1, Math.max(0, max / PEAK_MAX)));
  }
  return heights;
}

/** `1:05`, or `1:02:03` from an hour on. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** Which channel routing a stereo meeting player asks for. */
export type ChannelMix = "both" | "me" | "them";

/** The compact stereo channel control's order and labels. */
export const CHANNEL_MIXES: readonly ChannelMix[] = ["both", "me", "them"];

/**
 * The Web Audio graph a stereo part routes through. `Me` is the left channel and `Them` the right
 * channel. `leftTo` and `rightTo` name the merger inputs each channel feeds; a channel with an
 * empty list is disconnected and muted. Soloing sends the chosen channel to both ears.
 */
export type ChannelRouting = {
  leftGain: number;
  rightGain: number;
  leftTo: readonly number[];
  rightTo: readonly number[];
};

export function channelRouting(mix: ChannelMix): ChannelRouting {
  switch (mix) {
    case "me":
      return { leftGain: 1, rightGain: 0, leftTo: [0, 1], rightTo: [] };
    case "them":
      return { leftGain: 0, rightGain: 1, leftTo: [], rightTo: [0, 1] };
    case "both":
      return { leftGain: 1, rightGain: 1, leftTo: [0], rightTo: [1] };
  }
}

/** True when this webview exposes the Web Audio API the stereo control needs. */
export function hasAudioContext(): boolean {
  return typeof globalThis.AudioContext === "function";
}

/** Decimal units: `670 MB`, `1.2 GB`, `15.0 MB`, `512 KB`. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e7) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}
