import { NOTE_BODY_LIMIT_BYTES } from "@rumik/sync-react";

/** From this share of the body cap the member is told the note is nearly full (non-blocking). */
export const DICTATION_WARN_RATIO = 0.85;
/** Room kept under the cap for the link paragraph, the editor's own markup and the next save. */
export const DICTATION_HEADROOM_BYTES = 8 * 1024;
/** The largest paragraph dictation writes, counted on its JSON-escaped UTF-8 text. */
export const DICTATION_MAX_PARAGRAPH_BYTES = 16 * 1024;

const encoder = new TextEncoder();
const utf8Length = (value: string): number => encoder.encode(value).length;

/**
 * What one dictated paragraph adds to the note body, as the editor stores it: the UTF-8 bytes of
 * its JSON node plus the `,` that separates it from the previous node.
 */
export function appendedBytes(text: string): number {
  const node = { type: "paragraph", content: [{ type: "text", text }] };
  return utf8Length(JSON.stringify(node)) + 1;
}

export type DictationAppendPlan = {
  /** `rollover`: the text belongs in a fresh continuation note, the current one is full. */
  action: "append" | "rollover";
  /** The body reaches the warning threshold with this text: tell the member, do not block. */
  warn: boolean;
};

export function planDictationAppend(input: {
  bodyBytes: number;
  text: string;
}): DictationAppendPlan {
  const after = input.bodyBytes + appendedBytes(input.text);
  return {
    action: after > NOTE_BODY_LIMIT_BYTES - DICTATION_HEADROOM_BYTES ? "rollover" : "append",
    warn: after >= NOTE_BODY_LIMIT_BYTES * DICTATION_WARN_RATIO,
  };
}

/** True when the paragraph still fits under the hard cap (no headroom): the last resort. */
export function fitsHardLimit(bodyBytes: number, text: string): boolean {
  return bodyBytes + appendedBytes(text) <= NOTE_BODY_LIMIT_BYTES;
}

/** Size of a text node's string as stored: JSON escapes count, the quotes do not. */
const storedTextBytes = (text: string): number => utf8Length(JSON.stringify(text)) - 2;

/** Cuts `text` on code point boundaries into pieces of at most `max` stored bytes. */
function hardSplit(text: string, max: number): string[] {
  const pieces: string[] = [];
  let current = "";
  let size = 0;
  for (const char of text) {
    const bytes = storedTextBytes(char);
    if (size + bytes > max && current !== "") {
      pieces.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  if (current !== "") pieces.push(current);
  return pieces;
}

/** Sentences that end in a full-width mark are written without a space after it. */
const joinerAfter = (text: string): string => (/[。！？…]$/u.test(text) ? "" : " ");

/**
 * Packs `units` into pieces of at most `max` stored bytes, joined by a space (none after a full-width stop). A unit over the cap
 * goes to `split`, which cuts it into smaller units that fit.
 */
function pack(units: string[], max: number, split: (unit: string) => string[]) {
  const pieces: string[] = [];
  let current = "";
  const flush = () => {
    if (current !== "") pieces.push(current);
    current = "";
  };
  for (const unit of units) {
    if (storedTextBytes(unit) > max) {
      flush();
      const parts = split(unit);
      pieces.push(...parts.slice(0, -1));
      current = parts.at(-1) ?? "";
      continue;
    }
    const joined = current === "" ? unit : current + joinerAfter(current) + unit;
    if (storedTextBytes(joined) <= max) {
      current = joined;
    } else {
      flush();
      current = unit;
    }
  }
  flush();
  return pieces;
}

/**
 * Splits one transcribed segment into paragraphs no larger than `max` stored bytes, on sentence
 * ends first, then on whitespace, then (for text with neither) on code points. Only the
 * whitespace at a cut is dropped: no other character is ever lost.
 */
export function splitDictationText(
  text: string,
  max: number = DICTATION_MAX_PARAGRAPH_BYTES,
): string[] {
  const body = text.trim();
  if (body === "") return [];
  if (storedTextBytes(body) <= max) return [body];
  const sentences = body.split(/(?<=[.!?。！？…])\s*/u).filter((part) => part !== "");
  return pack(sentences, max, (sentence) =>
    pack(
      sentence.split(/\s+/u).filter((word) => word !== ""),
      max,
      (word) => hardSplit(word, max),
    ),
  );
}
