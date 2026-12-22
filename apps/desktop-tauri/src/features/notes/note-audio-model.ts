// The peak and channel-mix math lives in web-ui, where the recording block plays audio too.
export {
  bucketPeaks,
  CHANNEL_MIXES,
  channelRouting,
  hasAudioContext,
  MAX_BARS,
  PEAK_MAX,
  type ChannelMix,
  type ChannelRouting,
} from "@rumik/web-ui";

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

/** `1:05`, or `1:02:03` from an hour on. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** Decimal units: `670 MB`, `1.2 GB`, `15.0 MB`, `512 KB`. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e7) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}
