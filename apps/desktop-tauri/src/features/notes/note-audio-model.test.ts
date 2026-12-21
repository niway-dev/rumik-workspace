import { describe, expect, it } from "vitest";
import {
  CHANNEL_MIXES,
  MAX_BARS,
  bucketPeaks,
  channelRouting,
  formatBytes,
  formatDuration,
  noteAudioUrl,
} from "./note-audio-model";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120.0";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36";

describe("noteAudioUrl", () => {
  it("uses the custom scheme on macOS and Linux webviews", () => {
    expect(noteAudioUrl("a1", MAC)).toBe("rumik-audio://localhost/a1");
    expect(noteAudioUrl("a1", LINUX)).toBe("rumik-audio://localhost/a1");
  });

  it("uses the http form on Windows and Android webviews", () => {
    expect(noteAudioUrl("a1", WINDOWS)).toBe("http://rumik-audio.localhost/a1");
    expect(noteAudioUrl("a1", ANDROID)).toBe("http://rumik-audio.localhost/a1");
  });

  it("carries only the id, escaped", () => {
    expect(noteAudioUrl("a/b c", MAC)).toBe("rumik-audio://localhost/a%2Fb%20c");
  });
});

describe("bucketPeaks", () => {
  it("returns nothing for no peaks", () => {
    expect(bucketPeaks([])).toEqual([]);
  });

  it("keeps a short recording one bar per value, scaled to 0..1", () => {
    expect(bucketPeaks([0, 127, 63.5])).toEqual([0, 1, 0.5]);
  });

  it("takes the maximum of each bucket and never draws more than the cap", () => {
    const peaks = Array.from({ length: 6000 }, (_, index) => (index === 1234 ? 127 : 10));
    const bars = bucketPeaks(peaks);
    expect(bars).toHaveLength(MAX_BARS);
    expect(bars.filter((height) => height === 1)).toHaveLength(1);
    expect(bars[Math.floor(1234 / 10)]).toBe(1);
    expect(bars[0]).toBeCloseTo(10 / 127);
  });

  it("covers every value when the length does not divide evenly", () => {
    const peaks = Array.from({ length: 1001 }, () => 0);
    peaks[1000] = 127;
    expect(bucketPeaks(peaks, 600).at(-1)).toBe(1);
  });
});

describe("stereo channel routing", () => {
  it("lists Both, Me and Them in that order", () => {
    expect(CHANNEL_MIXES).toEqual(["both", "me", "them"]);
  });

  it("plays each ear on its own channel for Both", () => {
    expect(channelRouting("both")).toEqual({
      leftGain: 1,
      rightGain: 1,
      leftTo: [0],
      rightTo: [1],
    });
  });

  it("sends Me (left) to both ears and mutes Them, and the reverse for Them", () => {
    expect(channelRouting("me")).toEqual({
      leftGain: 1,
      rightGain: 0,
      leftTo: [0, 1],
      rightTo: [],
    });
    expect(channelRouting("them")).toEqual({
      leftGain: 0,
      rightGain: 1,
      leftTo: [],
      rightTo: [0, 1],
    });
  });
});

describe("formatting", () => {
  it("formats durations and sizes in human units", () => {
    expect(formatDuration(65_000)).toBe("1:05");
    expect(formatDuration(3_723_000)).toBe("1:02:03");
    expect(formatBytes(670_000_000)).toBe("670 MB");
    expect(formatBytes(1_200_000_000)).toBe("1.2 GB");
    expect(formatBytes(2_500)).toBe("3 KB");
  });
});
