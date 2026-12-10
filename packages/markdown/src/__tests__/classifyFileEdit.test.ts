import { describe, expect, it } from "vitest";
import {
  classifyMirrorScan,
  markdownToProsemirror,
  type FileEditResult,
  type ManifestEntry,
  type MirrorScanInput,
} from "../index";

const ID_A = "01900000-0000-7000-8000-00000000000a";
const ID_B = "01900000-0000-7000-8000-00000000000b";

/** Parses, and is the plain paragraph the doc names as the smallest parsing content. */
const PARAGRAPH = "hello\n";
/** Does not parse: `callout:INFO` is outside the dialect. */
const UNPARSEABLE = "> [!INFO] x\n";

const hash = (content: string) => `hash:${content}`;
const withId = (id: string, body = PARAGRAPH) => `---\nid: ${id}\n---\n\n${body}`;
const entry = (path: string, documentId: string, exportedRev: number, content: string) =>
  ({ path, documentId, exportedRev, contentHash: hash(content) }) satisfies ManifestEntry;
const doc = (content: string) => markdownToProsemirror(content);

type Row = { name: string; input: MirrorScanInput; expected: FileEditResult[] };

const rows: Row[] = [
  {
    name: "unchanged",
    input: {
      manifest: [entry("a.md", ID_A, 1, PARAGRAPH)],
      files: [{ path: "a.md", content: PARAGRAPH }],
      heads: new Map([[ID_A, 1]]),
      hash,
    },
    expected: [{ kind: "unchanged", path: "a.md", documentId: ID_A }],
  },
  {
    name: "tracked parse failure",
    input: {
      manifest: [entry("a.md", ID_A, 1, PARAGRAPH)],
      files: [{ path: "a.md", content: UNPARSEABLE }],
      heads: new Map([[ID_A, 1]]),
      hash,
    },
    expected: [{ kind: "importError", path: "a.md", line: 1, construct: "callout:INFO" }],
  },
  {
    name: "edit at head",
    input: {
      manifest: [entry("a.md", ID_A, 2, PARAGRAPH)],
      files: [{ path: "a.md", content: "changed\n" }],
      heads: new Map([[ID_A, 2]]),
      hash,
    },
    expected: [{ kind: "edit", path: "a.md", documentId: ID_A, baseRev: 2, doc: doc("changed\n") }],
  },
  {
    name: "conflict head ahead",
    input: {
      manifest: [entry("a.md", ID_A, 2, PARAGRAPH)],
      files: [{ path: "a.md", content: "changed\n" }],
      heads: new Map([[ID_A, 5]]),
      hash,
    },
    expected: [
      {
        kind: "conflict",
        path: "a.md",
        documentId: ID_A,
        baseRev: 2,
        headRev: 5,
        doc: doc("changed\n"),
      },
    ],
  },
  {
    name: "conflict head behind",
    input: {
      manifest: [entry("a.md", ID_A, 5, PARAGRAPH)],
      files: [{ path: "a.md", content: "changed\n" }],
      heads: new Map([[ID_A, 2]]),
      hash,
    },
    expected: [
      {
        kind: "conflict",
        path: "a.md",
        documentId: ID_A,
        baseRev: 5,
        headRev: 2,
        doc: doc("changed\n"),
      },
    ],
  },
  {
    name: "rename",
    input: {
      manifest: [entry("a.md", ID_A, 3, PARAGRAPH)],
      files: [{ path: "b.md", content: withId(ID_A, "moved\n") }],
      heads: new Map([[ID_A, 3]]),
      hash,
    },
    expected: [
      {
        kind: "rename",
        fromPath: "a.md",
        toPath: "b.md",
        documentId: ID_A,
        baseRev: 3,
        doc: doc(withId(ID_A, "moved\n")),
        changed: true,
      },
    ],
  },
  {
    name: "deleted",
    input: {
      manifest: [entry("a.md", ID_A, 1, PARAGRAPH)],
      files: [],
      heads: new Map([[ID_A, 1]]),
      hash,
    },
    expected: [{ kind: "deleted", path: "a.md", documentId: ID_A }],
  },
  {
    name: "unknownBase unclaimed id",
    input: {
      manifest: [],
      files: [{ path: "a.md", content: withId(ID_B) }],
      heads: new Map(),
      hash,
    },
    expected: [{ kind: "unknownBase", path: "a.md", claimedId: ID_B, doc: doc(withId(ID_B)) }],
  },
  {
    name: "newDocument",
    input: { manifest: [], files: [{ path: "a.md", content: PARAGRAPH }], heads: new Map(), hash },
    expected: [{ kind: "newDocument", path: "a.md", doc: doc(PARAGRAPH) }],
  },
  {
    name: "malformed id",
    input: {
      manifest: [],
      files: [{ path: "a.md", content: withId("abc") }],
      heads: new Map(),
      hash,
    },
    expected: [{ kind: "newDocument", path: "a.md", doc: doc(withId("abc")) }],
  },
  {
    name: "two claimants",
    input: {
      manifest: [entry("a.md", ID_A, 1, PARAGRAPH)],
      files: [
        { path: "c.md", content: withId(ID_A, "second\n") },
        { path: "b.md", content: withId(ID_A, "first\n") },
      ],
      heads: new Map([[ID_A, 1]]),
      hash,
    },
    expected: [
      {
        kind: "rename",
        fromPath: "a.md",
        toPath: "b.md",
        documentId: ID_A,
        baseRev: 1,
        doc: doc(withId(ID_A, "first\n")),
        changed: true,
      },
      {
        kind: "unknownBase",
        path: "c.md",
        claimedId: ID_A,
        doc: doc(withId(ID_A, "second\n")),
      },
    ],
  },
  {
    name: "untracked parse failure",
    input: {
      manifest: [entry("a.md", ID_A, 1, PARAGRAPH)],
      files: [{ path: "b.md", content: withId(ID_A, UNPARSEABLE) }],
      heads: new Map([[ID_A, 1]]),
      hash,
    },
    expected: [
      { kind: "deleted", path: "a.md", documentId: ID_A },
      // Line 5 of the whole file: the frontmatter block counts.
      { kind: "importError", path: "b.md", line: 5, construct: "callout:INFO" },
    ],
  },
  {
    name: "unknownBase live id",
    input: {
      manifest: [entry("a.md", ID_A, 1, PARAGRAPH)],
      files: [
        { path: "a.md", content: PARAGRAPH },
        { path: "b.md", content: withId(ID_A) },
      ],
      heads: new Map([[ID_A, 1]]),
      hash,
    },
    expected: [
      { kind: "unchanged", path: "a.md", documentId: ID_A },
      { kind: "unknownBase", path: "b.md", claimedId: ID_A, doc: doc(withId(ID_A)) },
    ],
  },
];

describe("classifyFileEdit", () => {
  it.each(rows.map((row) => [row.name, row] as const))("classifyFileEdit %s", (_name, row) => {
    expect(classifyMirrorScan(row.input)).toEqual(row.expected);
  });

  it("classifyFileEdit duplicate manifest entry", () => {
    const cases = [
      {
        manifest: [entry("a.md", ID_A, 1, PARAGRAPH), entry("a.md", ID_B, 1, PARAGRAPH)],
        message: "Invalid manifest: duplicate path a.md",
      },
      {
        manifest: [entry("a.md", ID_A, 1, PARAGRAPH), entry("b.md", ID_A, 1, PARAGRAPH)],
        message: `Invalid manifest: duplicate documentId ${ID_A}`,
      },
    ];
    for (const { manifest, message } of cases) {
      expect(() => classifyMirrorScan({ manifest, files: [], heads: new Map(), hash })).toThrow(
        new Error(message),
      );
    }
  });
});
