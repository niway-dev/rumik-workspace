import { describe, expect, it } from "vitest";
import { labelPhrase } from "./speaker-label";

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
