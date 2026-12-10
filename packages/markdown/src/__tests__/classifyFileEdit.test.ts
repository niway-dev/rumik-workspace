import fc from "fast-check";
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

  it("classifyFileEdit never loses a path", () => {
    const paths = ["a.md", "b.md", "c.md", "d.md", "e.md", "sub/f.md"];
    // Ids 0-7 are valid UUIDv7s; the manifest takes the first ids, so the rest are unknown bases.
    const idAt = (index: number) => `01900000-0000-7000-8000-00000000000${index}`;
    const idIndex = fc.integer({ min: 0, max: 7 });
    const contentArbitrary = fc.oneof(
      fc.constantFrom(
        PARAGRAPH,
        "changed\n",
        UNPARSEABLE,
        "---\nid: abc\n---\n\nhello\n",
        "\uFEFFhello\r\n",
      ),
      idIndex.map((index) => withId(idAt(index))),
      idIndex.map((index) => withId(idAt(index), UNPARSEABLE)),
    );
    const scanArbitrary = fc.record({
      // The manifest hash is over a pool content, so a scanned file can match it (unchanged).
      manifest: fc.uniqueArray(
        fc.tuple(fc.constantFrom(...paths), contentArbitrary, fc.integer({ min: 1, max: 3 })),
        { selector: ([path]) => path, maxLength: 6 },
      ),
      files: fc.uniqueArray(fc.tuple(fc.constantFrom(...paths), contentArbitrary), {
        selector: ([path]) => path,
        maxLength: 6,
      }),
      heads: fc.array(fc.tuple(idIndex, fc.integer({ min: 0, max: 4 })), { maxLength: 8 }),
    });

    fc.assert(
      fc.property(scanArbitrary, (scan) => {
        // The manifest id is its index, so ids are unique by construction.
        const manifest = scan.manifest.map(([path, content, rev], index) =>
          entry(path, idAt(index), rev, content),
        );
        const files = scan.files.map(([path, content]) => ({ path, content }));
        const heads = new Map(scan.heads.map(([index, rev]) => [idAt(index), rev]));

        const results = classifyMirrorScan({ manifest, files, heads, hash });

        const pathsOf = (result: FileEditResult) =>
          result.kind === "rename" ? [result.fromPath, result.toPath] : [result.path];
        const covered = results.flatMap(pathsOf);
        const expected = [
          ...new Set([...manifest.map((m) => m.path), ...files.map((f) => f.path)]),
        ];
        // Every manifest path and every scanned path appears in exactly one result.
        expect([...covered].sort()).toEqual([...expected].sort());
        expect(results).toHaveLength(
          expected.length - results.filter((result) => result.kind === "rename").length,
        );

        // A tracked path that is no longer scanned is deleted or renamed, never anything else.
        const scanned = new Set(files.map((file) => file.path));
        for (const tracked of manifest.filter((m) => !scanned.has(m.path))) {
          const result = results.find((r) => pathsOf(r).includes(tracked.path));
          expect(result?.kind === "deleted" || result?.kind === "rename").toBe(true);
          if (result?.kind === "rename") expect(result.fromPath).toBe(tracked.path);
        }
      }),
      { numRuns: Number(process.env.MARKDOWN_PROPERTY_RUNS ?? 500) },
    );
  });
});
