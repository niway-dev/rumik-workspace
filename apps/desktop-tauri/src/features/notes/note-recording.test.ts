import { describe, expect, it } from "vitest";
import { endedAtOf, recordingAudioOf } from "./note-recording";

describe("endedAtOf", () => {
  const base = { title: "", durationMs: 60_000, resumedAt: [], pauses: [] };

  it("is the start plus the length plus the pauses of a single-session block", () => {
    expect(
      endedAtOf({ ...base, startedAt: 1_000, pauses: [{ offsetMs: 10_000, durationMs: 5_000 }] }),
    ).toBe(66_000);
  });

  it("is unknown with later sessions or without a start", () => {
    expect(endedAtOf({ ...base, startedAt: 1_000, resumedAt: [90_000] })).toBeNull();
    expect(endedAtOf({ ...base, startedAt: null })).toBeNull();
  });
});

describe("recordingAudioOf", () => {
  it("passes the stored expiry of each part through, kept or not", () => {
    const part = {
      audioId: "a",
      durationMs: 1_000,
      createdAt: 5,
      channelMode: "mono",
      hasPeaks: false,
    };
    const audio = recordingAudioOf({
      profileKey: "abc.db",
      parts: [
        { ...part, expiresAt: 99 },
        { ...part, audioId: "b", expiresAt: null },
      ],
      peaks: async () => null,
      removeAll: async () => {},
      retranscribe: async () => [],
    } as never);
    expect(audio?.parts.map((entry) => entry.expiresAt)).toEqual([99, null]);
  });
});
