import { NOTE_BODY_LIMIT_BYTES, noteBodySize } from "@rumik/sync-react";
import { describe, expect, it } from "vitest";
import {
  DICTATION_HEADROOM_BYTES,
  DICTATION_MAX_PARAGRAPH_BYTES,
  DICTATION_WARN_RATIO,
  appendedBytes,
  fitsHardLimit,
  planDictationAppend,
  splitDictationText,
} from "./rollover";

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(paragraph) });
const bytes = (text: string) => new TextEncoder().encode(text).length;

describe("appendedBytes", () => {
  it.each([
    "hello",
    "héllo wörld",
    "日本語のテキスト",
    "emoji 😀🎉 mix",
    'quote " and \\ slash',
    "",
  ])("matches what the editor stores for %j", (text) => {
    const before = noteBodySize(doc("seed")).bodyBytes;
    const after = noteBodySize(doc("seed", text)).bodyBytes;
    // A second node adds its JSON plus one comma.
    expect(appendedBytes(text)).toBe(after - before);
  });
});

describe("planDictationAppend", () => {
  const limit = NOTE_BODY_LIMIT_BYTES - DICTATION_HEADROOM_BYTES;

  it("appends to a small body without a warning", () => {
    expect(planDictationAppend({ bodyBytes: 100, text: "hi" })).toEqual({
      action: "append",
      warn: false,
    });
  });

  it("appends exactly at the headroom threshold and rolls over one byte past it", () => {
    const text = "exact";
    const added = appendedBytes(text);
    expect(planDictationAppend({ bodyBytes: limit - added, text }).action).toBe("append");
    expect(planDictationAppend({ bodyBytes: limit - added + 1, text }).action).toBe("rollover");
  });

  it("warns from 85% of the cap, exactly at the threshold", () => {
    const text = "word";
    const added = appendedBytes(text);
    const threshold = NOTE_BODY_LIMIT_BYTES * DICTATION_WARN_RATIO;
    expect(DICTATION_WARN_RATIO).toBe(0.85);
    expect(planDictationAppend({ bodyBytes: Math.ceil(threshold) - added - 1, text }).warn).toBe(
      false,
    );
    expect(planDictationAppend({ bodyBytes: Math.ceil(threshold) - added, text }).warn).toBe(true);
  });

  it("keeps warning once past the threshold, including when it rolls over", () => {
    const plan = planDictationAppend({ bodyBytes: limit, text: "x" });
    expect(plan).toEqual({ action: "rollover", warn: true });
  });

  it("counts multibyte text by bytes, not characters", () => {
    const text = "日".repeat(1000);
    expect(appendedBytes(text)).toBeGreaterThan(3000);
    const bodyBytes = limit - appendedBytes(text);
    expect(planDictationAppend({ bodyBytes, text }).action).toBe("append");
    expect(planDictationAppend({ bodyBytes: bodyBytes + 1, text }).action).toBe("rollover");
    const emoji = "😀".repeat(1000);
    expect(appendedBytes(emoji)).toBeGreaterThan(4000);
  });

  it("agrees with the real body size for any sequence of appends: never passes the cap", () => {
    // Property-style: grow a note with mixed text until the planner says rollover.
    const samples = ["plain words here.", "日本語の文章です。", "emoji 😀 fun", "x".repeat(900)];
    // The body only grows, so its size is tracked with `appendedBytes` (checked against the real
    // size above) and measured for real once at the end: re-serializing the whole note on every
    // step made this loop quadratic, and it timed out on a loaded CI runner.
    const content = doc();
    let bodyBytes = noteBodySize(content).bodyBytes;
    let step = 0;
    for (;;) {
      const text = `${samples[step % samples.length]} ${step}`;
      if (planDictationAppend({ bodyBytes, text }).action === "rollover") break;
      content.content.push(paragraph(text));
      // The first node adds no comma, so its size is measured.
      bodyBytes =
        content.content.length === 1
          ? noteBodySize(content).bodyBytes
          : bodyBytes + appendedBytes(text);
      expect(bodyBytes).toBeLessThanOrEqual(limit);
      step += 1;
    }
    expect(noteBodySize(content).bodyBytes).toBe(bodyBytes);
    expect(step).toBeGreaterThan(100);
    expect(noteBodySize(content).overLimit).toBe(false);
  });

  it("a segment bigger than the whole cap always rolls over, and the hard limit refuses it", () => {
    const huge = "a".repeat(NOTE_BODY_LIMIT_BYTES + 1);
    expect(planDictationAppend({ bodyBytes: 0, text: huge }).action).toBe("rollover");
    expect(fitsHardLimit(0, huge)).toBe(false);
    expect(fitsHardLimit(0, "small")).toBe(true);
  });
});

describe("splitDictationText", () => {
  const stored = (text: string) => bytes(JSON.stringify(text)) - 2;

  it("returns nothing for blank text and one piece for a short one", () => {
    expect(splitDictationText("   ")).toEqual([]);
    expect(splitDictationText("  short text ")).toEqual(["short text"]);
  });

  it("splits a segment bigger than the whole cap on sentences with no paragraph over 16 KiB", () => {
    const sentence = "This is one dictated sentence about nothing in particular. ";
    const text = sentence.repeat(Math.ceil((NOTE_BODY_LIMIT_BYTES * 1.2) / sentence.length));
    const pieces = splitDictationText(text);
    expect(pieces.length).toBeGreaterThan(30);
    for (const piece of pieces) {
      expect(stored(piece)).toBeLessThanOrEqual(DICTATION_MAX_PARAGRAPH_BYTES);
      expect(piece.endsWith(".")).toBe(true);
    }
    expect(pieces.join(" ") === text.trim()).toBe(true);
  });

  it("splits multibyte text without cutting a code point and loses no character", () => {
    const text = "日本語😀".repeat(20_000);
    const pieces = splitDictationText(text);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(stored(piece)).toBeLessThanOrEqual(DICTATION_MAX_PARAGRAPH_BYTES);
      expect(piece).not.toContain("�");
    }
    expect(pieces.join("") === text).toBe(true);
  });

  it("splits CJK sentences on the full stop", () => {
    const text = "これは文です。".repeat(4000);
    const pieces = splitDictationText(text);
    for (const piece of pieces) {
      expect(stored(piece)).toBeLessThanOrEqual(DICTATION_MAX_PARAGRAPH_BYTES);
      expect(piece.endsWith("。")).toBe(true);
    }
    expect(pieces.join("") === text).toBe(true);
  });

  it("falls back to words, then to code points, for text with no sentence end", () => {
    const words = Array.from({ length: 8000 }, (_, index) => `word${index}`).join(" ");
    const byWords = splitDictationText(words);
    expect(byWords.join(" ") === words).toBe(true);
    for (const piece of byWords) expect(stored(piece)).toBeLessThanOrEqual(16 * 1024);

    const blob = "z".repeat(50_000);
    const byChars = splitDictationText(blob);
    expect(byChars.length).toBe(4);
    expect(byChars.join("") === blob).toBe(true);
  });

  it("counts JSON escapes, so a quote-heavy piece still fits once stored", () => {
    const text = '"'.repeat(30_000);
    for (const piece of splitDictationText(text)) {
      expect(stored(piece)).toBeLessThanOrEqual(DICTATION_MAX_PARAGRAPH_BYTES);
    }
  });

  it("honours a smaller cap and keeps every character", () => {
    const pieces = splitDictationText("One two three. Four five six. Seven.", 16);
    expect(pieces).toEqual(["One two three.", "Four five six.", "Seven."]);
  });
});
