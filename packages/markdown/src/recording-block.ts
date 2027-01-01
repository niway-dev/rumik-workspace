// A voice or meeting recording as a block of its own: the transcript lives in the node's
// attributes, so it moves, duplicates and deletes as one piece and typing around it never
// interleaves with spoken lines. In Markdown it is a fenced block with the reserved language
// `rumik-recording`: `key: value` headers, a `---` line, then one `[MM:SS] SPEAKER: text` per line.
import { Node, type NodeViewRenderer } from "@tiptap/core";

export const RECORDING_BLOCK_NAME = "recordingBlock";
export const RECORDING_FENCE_LANGUAGE = "rumik-recording";

export type RecordingKind = "voice" | "meeting";

export type RecordingLine = {
  /** `me`, `them`, or a name. */
  speaker: string;
  text: string;
  /** Recorded time before this line, over every session of the block. */
  offsetMs: number;
};

export type RecordingPause = {
  /** Recorded time before the interruption, on the same clock as a line's `offsetMs`. */
  offsetMs: number;
  /** Wall-clock time until recording went on. */
  durationMs: number;
};

export type RecordingBlockAttrs = {
  recordingId: string;
  kind: RecordingKind;
  title: string;
  /** Epoch ms of the first session; `null` while nothing was recorded. */
  startedAt: number | null;
  durationMs: number;
  /** How many times this recording was started (1, plus one per Continue recording). */
  segments: number;
  /** Epoch ms of each later session, which ties the device's audio parts to this block. */
  resumedAt: number[];
  /** Where the recording was interrupted (paused or continued later) and for how long. */
  pauses: RecordingPause[];
  lines: RecordingLine[];
};

const whole = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : fallback;

/** The attributes of a node as typed values, whatever was stored. */
export function recordingAttrs(attrs: Record<string, unknown> | undefined): RecordingBlockAttrs {
  const source = attrs ?? {};
  return {
    recordingId: String(source.recordingId ?? ""),
    kind: source.kind === "voice" ? "voice" : "meeting",
    title: String(source.title ?? ""),
    startedAt: typeof source.startedAt === "number" ? whole(source.startedAt) : null,
    durationMs: whole(source.durationMs),
    segments: Math.max(1, whole(source.segments, 1)),
    resumedAt: Array.isArray(source.resumedAt) ? source.resumedAt.map((at) => whole(at)) : [],
    pauses: Array.isArray(source.pauses)
      ? (source.pauses as Partial<RecordingPause>[]).map((pause) => ({
          offsetMs: whole(pause?.offsetMs),
          durationMs: whole(pause?.durationMs),
        }))
      : [],
    lines: Array.isArray(source.lines)
      ? (source.lines as Partial<RecordingLine>[]).map((line) => ({
          speaker: String(line?.speaker ?? ""),
          text: String(line?.text ?? ""),
          offsetMs: whole(line?.offsetMs),
        }))
      : [],
  };
}

/** `05:07`, or `75:03` past an hour; a fraction of a second is kept as `.mmm`. */
function timestamp(offsetMs: number): string {
  const minutes = Math.floor(offsetMs / 60_000);
  const seconds = Math.floor((offsetMs % 60_000) / 1000);
  const millis = offsetMs % 1000;
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(minutes)}:${pad(seconds)}${millis === 0 ? "" : `.${pad(millis, 3)}`}`;
}

const SPEAKER_TOKENS: Readonly<Record<string, string>> = { me: "ME", them: "THEM" };

// The characters that end a line for the patterns that read the fence back, so none is written raw.
const escapeValue = (value: string): string =>
  value
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

const UNESCAPED: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  u2028: "\u2028",
  u2029: "\u2029",
};

const unescapeValue = (value: string): string =>
  value.replace(/\\(u202[89]|.)/g, (_, code: string) => UNESCAPED[code] ?? code);

function escapeSpeaker(speaker: string): string {
  const token = SPEAKER_TOKENS[speaker];
  if (token !== undefined) return token;
  const escaped = escapeValue(speaker).replace(/:/g, "\\:");
  // A name that reads as one of the two tokens keeps its own spelling.
  return escaped === "ME" || escaped === "THEM" ? `\\${escaped}` : escaped;
}

function unescapeSpeaker(written: string): string {
  if (written === "ME") return "me";
  if (written === "THEM") return "them";
  return unescapeValue(written);
}

/** The content of the fence. Every attribute reads back exactly. */
export function serializeRecordingBlock(raw: Record<string, unknown> | undefined): string {
  const attrs = recordingAttrs(raw);
  const header = (key: string, value: string) => (value === "" ? `${key}:` : `${key}: ${value}`);
  return [
    header("id", escapeValue(attrs.recordingId)),
    header("kind", attrs.kind),
    header("title", escapeValue(attrs.title)),
    header("startedAt", attrs.startedAt === null ? "" : String(attrs.startedAt)),
    ...(attrs.resumedAt.length === 0 ? [] : [header("resumedAt", attrs.resumedAt.join(","))]),
    ...(attrs.pauses.length === 0
      ? []
      : [
          header(
            "pauses",
            attrs.pauses.map(({ offsetMs, durationMs }) => `${offsetMs}+${durationMs}`).join(","),
          ),
        ]),
    header("durationMs", String(attrs.durationMs)),
    header("segments", String(attrs.segments)),
    "---",
    ...attrs.lines.map(
      (line) =>
        `[${timestamp(line.offsetMs)}] ${escapeSpeaker(line.speaker)}: ${escapeValue(line.text)}`,
    ),
  ].join("\n");
}

const HEADER = /^([A-Za-z]+):(?: (.*))?$/;
const LINE = /^\[(\d+):([0-5]\d)(?:\.(\d{3}))?\] ((?:\\.|[^\\:])*): (.*)$/;
const HEADER_KEYS = new Set([
  "id",
  "kind",
  "title",
  "startedAt",
  "resumedAt",
  "pauses",
  "durationMs",
  "segments",
]);
const DIGITS = /^\d+$/;

/**
 * The attributes a fence holds, or the 0-based content line that is not part of the format. Blank
 * transcript lines are skipped; everything else that does not read is refused, never dropped.
 */
export function parseRecordingBlock(
  value: string,
): { ok: true; attrs: RecordingBlockAttrs } | { ok: false; line: number } {
  const source = value.split("\n");
  const headers = new Map<string, string>();
  let index = 0;
  for (; index < source.length && source[index] !== "---"; index += 1) {
    const match = HEADER.exec(source[index]!);
    const key = match?.[1];
    if (key === undefined || !HEADER_KEYS.has(key) || headers.has(key)) {
      return { ok: false, line: index };
    }
    const text = match?.[2] ?? "";
    const valid =
      key === "kind"
        ? text === "voice" || text === "meeting"
        : key === "startedAt"
          ? text === "" || DIGITS.test(text)
          : key === "resumedAt"
            ? /^\d+(,\d+)*$/.test(text)
            : key === "pauses"
              ? /^\d+\+\d+(,\d+\+\d+)*$/.test(text)
              : key === "durationMs" || key === "segments"
                ? DIGITS.test(text)
                : true;
    if (!valid) return { ok: false, line: index };
    headers.set(key, text);
  }
  if (index === source.length || !headers.has("id") || !headers.has("kind")) {
    return { ok: false, line: Math.min(index, source.length - 1) };
  }
  const lines: RecordingLine[] = [];
  for (index += 1; index < source.length; index += 1) {
    const row = source[index]!;
    if (row.trim() === "") continue;
    const match = LINE.exec(row);
    if (match === null) return { ok: false, line: index };
    const [, minutes, seconds, millis, speaker, text] = match;
    lines.push({
      speaker: unescapeSpeaker(speaker!),
      text: unescapeValue(text!),
      offsetMs: Number(minutes) * 60_000 + Number(seconds) * 1000 + Number(millis ?? 0),
    });
  }
  const startedAt = headers.get("startedAt") ?? "";
  const resumedAt = headers.get("resumedAt");
  const pauses = headers.get("pauses");
  return {
    ok: true,
    attrs: {
      recordingId: unescapeValue(headers.get("id")!),
      kind: headers.get("kind") as RecordingKind,
      title: unescapeValue(headers.get("title") ?? ""),
      startedAt: startedAt === "" ? null : Number(startedAt),
      durationMs: Number(headers.get("durationMs") ?? 0),
      segments: Math.max(1, Number(headers.get("segments") ?? 1)),
      resumedAt: resumedAt === undefined ? [] : resumedAt.split(",").map(Number),
      pauses:
        pauses === undefined
          ? []
          : pauses.split(",").map((pause) => {
              const [offsetMs, durationMs] = pause.split("+");
              return { offsetMs: Number(offsetMs), durationMs: Number(durationMs) };
            }),
      lines,
    },
  };
}

/** The title and the spoken lines as text, for a copy or a plain-text read of the document. */
export function recordingText(raw: Record<string, unknown> | undefined): string {
  const { title, lines } = recordingAttrs(raw);
  return [title, ...lines.map((line) => line.text)].filter((part) => part !== "").join("\n");
}

/** A `data-*` attribute that carries a JSON value through copy and paste. */
function jsonAttribute<T>(name: string, fallback: T) {
  return {
    default: fallback,
    // Typed by shape: this package also builds for runtimes with no DOM types.
    parseHTML: (element: { getAttribute(name: string): string | null }) => {
      try {
        return JSON.parse(element.getAttribute(name) ?? "") as T;
      } catch {
        return fallback;
      }
    },
    renderHTML: (attributes: Record<string, unknown>) => {
      const key = name.replace(/^data-/, "").replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
      return { [name]: JSON.stringify(attributes[key] ?? fallback) };
    },
  };
}

export function createRecordingBlock(view?: NodeViewRenderer) {
  return Node.create({
    name: RECORDING_BLOCK_NAME,
    group: "block",
    atom: true,
    selectable: true,
    // A draggable block turns a mouse drag over its transcript into a block drag, so its words could
    // not be selected. The block handle still moves it.
    draggable: false,

    addAttributes() {
      return {
        recordingId: {
          default: "",
          parseHTML: (element) => element.getAttribute("data-recording-id") ?? "",
          renderHTML: (attributes) => ({ "data-recording-id": attributes.recordingId }),
        },
        kind: {
          default: "meeting",
          parseHTML: (element) => element.getAttribute("data-kind") ?? "meeting",
          renderHTML: (attributes) => ({ "data-kind": attributes.kind }),
        },
        title: {
          default: "",
          parseHTML: (element) => element.getAttribute("data-title") ?? "",
          renderHTML: (attributes) => ({ "data-title": attributes.title }),
        },
        startedAt: jsonAttribute<number | null>("data-started-at", null),
        durationMs: jsonAttribute("data-duration-ms", 0),
        segments: jsonAttribute("data-segments", 1),
        resumedAt: jsonAttribute<number[]>("data-resumed-at", []),
        pauses: jsonAttribute<RecordingPause[]>("data-pauses", []),
        lines: jsonAttribute<RecordingLine[]>("data-lines", []),
      };
    },

    parseHTML() {
      return [{ tag: "div[data-recording-block]" }];
    },

    renderHTML({ node, HTMLAttributes }) {
      const { title, lines } = recordingAttrs(node.attrs);
      return [
        "div",
        { ...HTMLAttributes, "data-recording-block": "" },
        ["p", title],
        ...lines.map((line) => ["p", `${line.speaker}: ${line.text}`]),
      ];
    },

    renderText({ node }) {
      return recordingText(node.attrs);
    },

    ...(view === undefined
      ? {}
      : {
          addNodeView() {
            return view;
          },
        }),
  });
}
