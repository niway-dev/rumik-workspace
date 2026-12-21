import { describe, expect, it } from "vitest";
import { formatMeetingTimestamp, labelPhrase, meetingPhrase } from "./speaker-label";

describe("labelPhrase", () => {
  it("prefixes the microphone as Me and the system audio as Them", () => {
    expect(labelPhrase("hello there", "me")).toBe("Me: hello there");
    expect(labelPhrase("  and you  ", "them")).toBe("Them: and you");
  });

  it("leaves plain dictation untouched", () => {
    expect(labelPhrase("hello", null)).toBe("hello");
    expect(labelPhrase("hello", undefined)).toBe("hello");
  });

  it("never labels an empty phrase", () => {
    expect(labelPhrase("   ", "me")).toBe("   ");
  });
});

describe("formatMeetingTimestamp", () => {
  it("formats elapsed milliseconds as [MM:SS] with total minutes", () => {
    expect(formatMeetingTimestamp(0)).toBe("[00:00]");
    expect(formatMeetingTimestamp(65_000)).toBe("[01:05]");
    expect(formatMeetingTimestamp(75 * 60_000 + 3_000)).toBe("[75:03]");
    expect(formatMeetingTimestamp(-5_000)).toBe("[00:00]");
    expect(formatMeetingTimestamp(999)).toBe("[00:00]");
  });
});

describe("meetingPhrase", () => {
  it("prefixes meeting phrases with the elapsed timestamp and speaker label", () => {
    expect(meetingPhrase("hello there", "me", 0)).toBe("[00:00] Me: hello there");
    expect(meetingPhrase("  and you  ", "them", 65_000)).toBe("[01:05] Them: and you");
  });

  it("leaves plain dictation and empty phrases unchanged", () => {
    expect(meetingPhrase("hello", null, 65_000)).toBe("hello");
    expect(meetingPhrase("hello", undefined, 65_000)).toBe("hello");
    expect(meetingPhrase("   ", "me", 65_000)).toBe("   ");
  });
});
