import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  classifyMirrorScan,
  exportDocMarkdown,
  markdownToProsemirror,
  sameMirrorBody,
} from "@rumik/markdown";
import { docKey, type DocRow } from "@rumik/domain/docs";
import {
  syncMirror,
  type FileEditInput,
  type MirrorCodec,
  type MirrorDeps,
  type MirrorEntry,
  type MirrorInput,
} from "../mirror";

const TEAM = "0192f3a4-0000-7000-8000-000000000001";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const normalize = (text: string) => text.replace(/\r\n/g, "\n").replace(/^﻿/, "");
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const body = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });

const codec: MirrorCodec = {
  classify: (input) => classifyMirrorScan(input),
  parse: (content) => {
    try {
      return markdownToProsemirror(content);
    } catch {
      return null;
    }
  },
  sameBody: sameMirrorBody,
  exportMarkdown: (doc, content) =>
    exportDocMarkdown(
      {
        id: doc.id,
        key: docKey(doc.number),
        title: doc.title,
        status: doc.status as "draft",
        tags: doc.tags,
      },
      content,
    ),
};

const ID1 = "0192f3a4-0000-7000-8000-0000000000a1";
const ID2 = "0192f3a4-0000-7000-8000-0000000000a2";
const ID3 = "0192f3a4-0000-7000-8000-0000000000a3";

function docRow(over: Partial<DocRow> & Pick<DocRow, "id" | "number">): DocRow {
  return {
    scopeKey: "ws",
    title: `Doc ${over.number}`,
    status: "draft",
    ownerMemberId: "m1",
    tags: [],
    ...over,
  };
}

function setup(docs: DocRow[], bodies: Record<string, { rev: number; content: unknown }>) {
  const disk = new Map<string, string>();
  const manifest = new Map<string, MirrorEntry>();
  const server = new Map(Object.entries(bodies));
  const edits: FileEditInput[] = [];
  const hints = new Map<string, string>();
  const quarantined: string[] = [];
  let offline = false;
  let clock = 1000;
  const deps: MirrorDeps = {
    fs: {
      scan: async () => ({
        files: [...disk].map(([path, content]) => ({
          path,
          content,
          fileHash: sha(content),
          contentHash: sha(normalize(content)),
        })),
        skipped: [],
      }),
      write: async (path, content, expected) => {
        const current = disk.get(path);
        if (expected === null ? current !== undefined : sha(current ?? "") !== expected) {
          throw new Error(`The file changed since it was last mirrored: ${path}`);
        }
        disk.set(path, content);
        return { fileHash: sha(content), contentHash: sha(normalize(content)) };
      },
      remove: async (path, expected) => {
        const current = disk.get(path);
        if (current !== undefined && sha(current) !== expected) {
          throw new Error(`The file changed since it was last mirrored: ${path}`);
        }
        disk.delete(path);
      },
      quarantine: async (path) => {
        const content = disk.get(path);
        if (content === undefined) return null;
        disk.delete(path);
        quarantined.push(path);
        disk.set(`conflicts/${path}`, content);
        return `conflicts/${path}`;
      },
      writeTeamHint: async (path, name) => {
        hints.set(path, name);
      },
    },
    manifest: {
      list: async () => [...manifest.values()],
      put: async (entry) => {
        manifest.set(entry.docId, entry);
      },
      delete: async (docId) => {
        manifest.delete(docId);
      },
    },
    codec,
    server: {
      fetchBody: async (docId) => {
        if (offline) throw new Error("offline");
        return server.get(docId) ?? null;
      },
    },
    changeset: {
      appendFileEdit: async (input) => {
        edits.push(input);
      },
    },
    now: () => (clock += 1),
  };
  const input: MirrorInput = {
    docs,
    folders: [],
    teamNames: new Map([[TEAM, "Platform"]]),
  };
  return {
    deps,
    input,
    disk,
    manifest,
    server,
    edits,
    hints,
    quarantined,
    setOffline: (value: boolean) => {
      offline = value;
    },
  };
}

const d1 = docRow({ id: ID1, number: 1, slug: "alpha" });
const PATH1 = "workspace/DOC-1-alpha.md";

describe("syncMirror: export", () => {
  it("writes each doc at its layout path with its id, and remembers it", async () => {
    const t = setup([d1, docRow({ id: ID2, number: 2, scopeKey: `team:${TEAM}`, slug: "beta" })], {
      [ID1]: { rev: 3, content: body("one") },
      [ID2]: { rev: 1, content: body("two") },
    });
    const report = await syncMirror(t.deps, t.input);
    expect(report.exported).toBe(2);
    expect([...t.disk.keys()].sort()).toEqual([`teams/${TEAM}/DOC-2-beta.md`, PATH1]);
    expect(t.disk.get(PATH1)).toContain(`id: ${ID1}`);
    expect(t.manifest.get(ID1)).toMatchObject({ relPath: PATH1, syncedBodyRev: 3 });
    expect(t.hints.get(`teams/${TEAM}/.team-name`)).toBe("Platform");
  });

  it("is idempotent: a second pass changes nothing", async () => {
    const t = setup([d1], { [ID1]: { rev: 3, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const before = new Map(t.disk);
    const report = await syncMirror(t.deps, t.input);
    expect(report).toMatchObject({ exported: 0, updated: 0, imported: 0, restored: 0, retired: 0 });
    expect(report.attention).toEqual([]);
    expect(t.disk).toEqual(before);
  });

  it("rewrites an unedited file when the server's body moved on", async () => {
    const t = setup([d1], { [ID1]: { rev: 3, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.server.set(ID1, { rev: 4, content: body("one", "two") });
    const report = await syncMirror(t.deps, t.input);
    expect(report.updated).toBe(1);
    expect(t.disk.get(PATH1)).toContain("two");
    expect(t.manifest.get(ID1)?.syncedBodyRev).toBe(4);
  });

  it("moves an unedited file when its title or folder changed, never leaving two copies", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const renamed = { ...t.input, docs: [{ ...d1, slug: "gamma" }] };
    const report = await syncMirror(t.deps, renamed);
    expect(report.updated).toBe(1);
    expect([...t.disk.keys()]).toEqual(["workspace/DOC-1-gamma.md"]);
    expect(t.manifest.get(ID1)?.relPath).toBe("workspace/DOC-1-gamma.md");
  });

  it("reports a path taken by a file it did not write, and leaves that file alone", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    t.disk.set(PATH1, "my own notes\n");
    const report = await syncMirror(t.deps, t.input);
    expect(report.attention.map((item) => item.reason)).toContain("pathTaken");
    expect(t.disk.get(PATH1)).toBe("my own notes\n");
  });

  it("keeps going when one doc cannot be fetched (offline)", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    t.setOffline(true);
    const report = await syncMirror(t.deps, t.input);
    expect(report.exported).toBe(0);
    expect(report.attention[0]).toMatchObject({ reason: "error", docId: ID1 });
  });
});

describe("syncMirror: edits", () => {
  async function edited(rev = 3) {
    const t = setup([d1], { [ID1]: { rev, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const original = t.disk.get(PATH1)!;
    t.disk.set(PATH1, original.replace("one", "one, edited"));
    return t;
  }

  it("routes an edited file to the private changeset, based on the exported revision", async () => {
    const t = await edited();
    const report = await syncMirror(t.deps, t.input);
    expect(report.imported).toBe(1);
    expect(t.edits).toHaveLength(1);
    expect(t.edits[0]).toMatchObject({ docId: ID1, scopeKey: "ws", baseRev: 3 });
    expect(JSON.parse(t.edits[0]!.contentJson)).toEqual(body("one, edited"));
    expect(report.attention).toEqual([]);
  });

  it("never overwrites an edited file, even when the server's body moved on", async () => {
    const t = await edited();
    const mine = t.disk.get(PATH1);
    t.server.set(ID1, { rev: 9, content: body("somebody else") });
    const report = await syncMirror(t.deps, t.input);
    expect(t.disk.get(PATH1)).toBe(mine);
    expect(report.updated).toBe(0);
    expect(t.edits[0]).toMatchObject({ baseRev: 3 });
    expect(report.attention).toEqual([expect.objectContaining({ reason: "conflict", docId: ID1 })]);
  });

  it("does not route the same edit twice", async () => {
    const t = await edited();
    await syncMirror(t.deps, t.input);
    await syncMirror(t.deps, t.input);
    expect(t.edits).toHaveLength(1);
  });

  it("routes a second edit of the same file as another op", async () => {
    const t = await edited();
    await syncMirror(t.deps, t.input);
    t.disk.set(PATH1, t.disk.get(PATH1)! + "\nmore\n");
    await syncMirror(t.deps, t.input);
    expect(t.edits).toHaveLength(2);
  });

  it("adopts the file once the server's body equals it (the changeset was published)", async () => {
    const t = await edited();
    await syncMirror(t.deps, t.input);
    t.server.set(ID1, { rev: 4, content: body("one, edited") });
    const report = await syncMirror(t.deps, t.input);
    expect(report.attention).toEqual([]);
    expect(t.manifest.get(ID1)).toMatchObject({ syncedBodyRev: 4 });
    // The next pass sees an unedited file again.
    t.server.set(ID1, { rev: 5, content: body("one, edited", "later") });
    expect((await syncMirror(t.deps, t.input)).updated).toBe(1);
    expect(t.disk.get(PATH1)).toContain("later");
  });

  it("treats CRLF and a BOM as no edit", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.set(PATH1, "﻿" + t.disk.get(PATH1)!.replace(/\n/g, "\r\n"));
    const report = await syncMirror(t.deps, t.input);
    expect(t.edits).toEqual([]);
    expect(report.attention).toEqual([]);
  });

  it("keeps a draft's edit out of the changeset and says so", async () => {
    const draft = docRow({ id: ID3, number: 3, scopeKey: "user:m1", slug: "mine" });
    const t = setup([draft], { [ID3]: { rev: 1, content: body("private") } });
    await syncMirror(t.deps, t.input);
    const path = "drafts/DOC-3-mine.md";
    t.disk.set(path, t.disk.get(path)!.replace("private", "private, edited"));
    const report = await syncMirror(t.deps, t.input);
    expect(t.edits).toEqual([]);
    expect(report.attention).toEqual([expect.objectContaining({ reason: "draftReadOnly", path })]);
    expect(t.disk.get(path)).toContain("edited");
  });

  it("reports a file the importer cannot read, and one with no doc", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.set(PATH1, t.disk.get(PATH1)! + "\n<div>raw html</div>\n");
    t.disk.set("workspace/loose.md", "# Not a doc yet\n");
    const reasons = (await syncMirror(t.deps, t.input)).attention.map((item) => item.reason).sort();
    expect(reasons).toEqual(["importError", "newDocument"]);
    expect(t.edits).toEqual([]);
  });

  it("follows a file the person moved: an edit goes in, an unedited one is moved back", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const text = t.disk.get(PATH1)!;
    t.disk.delete(PATH1);
    t.disk.set("workspace/elsewhere.md", text.replace("one", "one, moved and edited"));
    const edit = await syncMirror(t.deps, t.input);
    expect(edit.imported).toBe(1);
    expect(t.manifest.get(ID1)?.relPath).toBe("workspace/elsewhere.md");

    const quiet = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(quiet.deps, quiet.input);
    const original = quiet.disk.get(PATH1)!;
    quiet.disk.delete(PATH1);
    quiet.disk.set("workspace/elsewhere.md", original);
    await syncMirror(quiet.deps, quiet.input);
    expect([...quiet.disk.keys()]).toEqual([PATH1]);
    expect(quiet.edits).toEqual([]);
  });
});

describe("syncMirror: deletes and retirement", () => {
  it("writes a deleted file back and says so; the doc is never deleted", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.delete(PATH1);
    const report = await syncMirror(t.deps, t.input);
    expect(report.restored).toBe(1);
    expect(t.disk.has(PATH1)).toBe(true);
    expect(report.attention).toEqual([expect.objectContaining({ reason: "restored" })]);
  });

  it("removes the clean file of an archived doc and forgets it", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const report = await syncMirror(t.deps, { ...t.input, docs: [{ ...d1, archivedAt: 5 }] });
    expect(report.retired).toBe(1);
    expect(t.disk.size).toBe(0);
    expect(t.manifest.size).toBe(0);
  });

  it("moves an edited file of an archived doc aside instead of deleting it", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.set(PATH1, t.disk.get(PATH1)!.replace("one", "one, edited"));
    const report = await syncMirror(t.deps, { ...t.input, docs: [] });
    expect(t.quarantined).toEqual([PATH1]);
    expect(t.disk.has(`conflicts/${PATH1}`)).toBe(true);
    expect(report.attention).toEqual([expect.objectContaining({ reason: "quarantined" })]);
    expect(t.manifest.size).toBe(0);
  });

  it("forgets the entry of a doc whose file is already gone", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.delete(PATH1);
    await syncMirror(t.deps, { ...t.input, docs: [] });
    expect(t.manifest.size).toBe(0);
  });

  it("follows a draft that was published: the file moves to the team folder", async () => {
    const draft = docRow({ id: ID3, number: 3, scopeKey: "user:m1", slug: "mine" });
    const t = setup([draft], { [ID3]: { rev: 1, content: body("private") } });
    await syncMirror(t.deps, t.input);
    await syncMirror(t.deps, {
      ...t.input,
      docs: [{ ...draft, scopeKey: `team:${TEAM}` }],
    });
    expect([...t.disk.keys()]).toEqual([`teams/${TEAM}/DOC-3-mine.md`]);
    expect(t.manifest.get(ID3)?.scopeKey).toBe(`team:${TEAM}`);
  });
});

describe("syncMirror: review regressions", () => {
  it("routes an edit of a doc with no body yet with base revision 0", async () => {
    const t = setup([d1], {});
    await syncMirror(t.deps, t.input);
    expect(t.manifest.get(ID1)?.syncedBodyRev).toBe(0);
    t.disk.set(PATH1, `${t.disk.get(PATH1)!}\nwritten offline\n`);
    const report = await syncMirror(t.deps, t.input);
    expect(report.imported).toBe(1);
    expect(t.edits[0]).toMatchObject({ docId: ID1, baseRev: 0 });
  });

  it("refuses an edit whose body is over 512 KiB and says so", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.set(PATH1, `${t.disk.get(PATH1)!}\n${"x".repeat(600 * 1024)}\n`);
    const report = await syncMirror(t.deps, t.input);
    expect(t.edits).toEqual([]);
    expect(report.attention).toEqual([
      expect.objectContaining({
        reason: "error",
        docId: ID1,
        detail: expect.stringContaining("512"),
      }),
    ]);
    // Parsing a 600 KiB body takes ~0.2 s alone but over 5 s on a loaded CI runner, where every
    // suite runs in parallel; the default 5 s timeout made this test flaky there.
  }, 30_000);

  it("flags a moved and edited file as a conflict when the server moved on", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const text = t.disk.get(PATH1)!;
    t.disk.delete(PATH1);
    t.disk.set("workspace/elsewhere.md", text.replace("one", "one, moved and edited"));
    t.server.set(ID1, { rev: 7, content: body("somebody else") });
    const report = await syncMirror(t.deps, t.input);
    expect(t.edits[0]).toMatchObject({ docId: ID1, baseRev: 1 });
    expect(report.attention).toEqual([expect.objectContaining({ reason: "conflict", docId: ID1 })]);
  });

  it("flags a moved and edited file as a conflict when the server restored an older revision", async () => {
    const t = setup([d1], { [ID1]: { rev: 5, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const text = t.disk.get(PATH1)!;
    t.disk.delete(PATH1);
    t.disk.set("workspace/elsewhere.md", text.replace("one", "one, moved and edited"));
    t.server.set(ID1, { rev: 3, content: body("restored") });
    const report = await syncMirror(t.deps, t.input);
    expect(t.edits[0]).toMatchObject({ docId: ID1, baseRev: 5 });
    expect(report.attention).toEqual([
      expect.objectContaining({
        reason: "conflict",
        docId: ID1,
        detail: expect.stringContaining("3"),
      }),
    ]);
  });

  it("writes nothing for a scope that was purged while the pass ran", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    const asked: string[] = [];
    t.deps.isScopeActive = async (scopeKey) => {
      asked.push(scopeKey);
      return false;
    };
    const report = await syncMirror(t.deps, t.input);
    expect(asked.length).toBeGreaterThan(0);
    expect(report.exported).toBe(0);
    expect([...t.disk.keys()]).toEqual([]);
    expect(t.manifest.size).toBe(0);
    expect(t.hints.size).toBe(0);
  });

  it("does not import the edit of an archived doc, only moves the file aside", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.set(PATH1, t.disk.get(PATH1)!.replace("one", "one, edited"));
    const report = await syncMirror(t.deps, { ...t.input, docs: [{ ...d1, archivedAt: 5 }] });
    expect(t.edits).toEqual([]);
    expect(report.imported).toBe(0);
    expect(t.quarantined).toEqual([PATH1]);
  });

  it("adopts a file that already holds the export when the manifest is empty", async () => {
    const t = setup([d1], { [ID1]: { rev: 2, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.manifest.clear();
    const report = await syncMirror(t.deps, t.input);
    expect(report.attention).toEqual([]);
    expect(t.edits).toEqual([]);
    expect(t.manifest.get(ID1)).toMatchObject({ relPath: PATH1, syncedBodyRev: 2 });
  });

  it("still reports a path taken by a different file when the manifest is empty", async () => {
    const t = setup([d1], { [ID1]: { rev: 2, content: body("one") } });
    t.disk.set(PATH1, "somebody else's notes\n");
    const report = await syncMirror(t.deps, t.input);
    expect(report.attention).toContainEqual(expect.objectContaining({ reason: "pathTaken" }));
    expect(t.disk.get(PATH1)).toBe("somebody else's notes\n");
  });

  it("keeps the file where it is when only the letter case of its path changed", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const report = await syncMirror(t.deps, { ...t.input, docs: [{ ...d1, slug: "Alpha" }] });
    expect(report.attention).toEqual([]);
    expect([...t.disk.keys()]).toEqual([PATH1]);
    expect(t.manifest.get(ID1)?.relPath).toBe(PATH1);
  });

  it("reads each body once per pass, even for an edited file", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.set(PATH1, t.disk.get(PATH1)!.replace("one", "one, edited"));
    let reads = 0;
    const fetchBody = t.deps.server.fetchBody;
    t.deps.server.fetchBody = async (docId) => {
      reads += 1;
      return fetchBody(docId);
    };
    await syncMirror(t.deps, t.input);
    expect(reads).toBe(1);
  });

  it("reports an unknown id, a new file and a skipped file without touching them", async () => {
    const t = setup([d1], { [ID1]: { rev: 1, content: body("one") } });
    await syncMirror(t.deps, t.input);
    t.disk.set(
      "workspace/stranger.md",
      `---\nid: 0192f3a4-0000-7000-8000-0000000000ff\n---\n\nx\n`,
    );
    t.disk.set("workspace/new.md", "# A new note\n");
    const scan = t.deps.fs.scan;
    t.deps.fs.scan = async () => {
      const result = await scan();
      return { ...result, skipped: [{ path: "workspace/CON.md", reason: "name is not allowed" }] };
    };
    const report = await syncMirror(t.deps, t.input);
    const reasons = report.attention.map((item) => item.reason).sort();
    expect(reasons).toEqual(["newDocument", "skipped", "unknownBase"]);
    expect(t.edits).toEqual([]);
  });
});

describe("syncMirror: a published edit written with its own Markdown", () => {
  const bullets = (...texts: string[]) => ({
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: texts.map((text) => ({ type: "listItem", content: [para(text)] })),
      },
      para("end"),
    ],
  });

  /** A mirrored list, then the same edit typed by hand: `*` bullets and extra blank lines. */
  async function handEdited() {
    const t = setup([d1], { [ID1]: { rev: 3, content: bullets("one") } });
    await syncMirror(t.deps, t.input);
    const exported = t.disk.get(PATH1)!;
    const mine = exported.replace("- one\n", "* one\n\n* two\n\n\n");
    expect(mine).not.toBe(exported);
    t.disk.set(PATH1, mine);
    const publish = () => t.server.set(ID1, { rev: 4, content: bullets("one", "two") });
    return { ...t, exported, mine, publish };
  }

  /** Adopted: clean at the server's revision, left alone, and followed again afterwards. */
  async function expectAdopted(
    t: Awaited<ReturnType<typeof handEdited>>,
    path: string,
    content: string,
  ) {
    expect(t.manifest.get(ID1)).toMatchObject({
      relPath: path,
      syncedBodyRev: 4,
      syncedContentHash: sha(normalize(content)),
      lastFileHash: sha(content),
    });
    const again = await syncMirror(t.deps, t.input);
    expect(again).toMatchObject({ imported: 0, updated: 0, attention: [] });
    expect(t.disk.get(path)).toBe(content);
    t.server.set(ID1, { rev: 5, content: bullets("one", "two", "three") });
    expect((await syncMirror(t.deps, t.input)).updated).toBe(1);
    expect(t.disk.get(PATH1)).toContain("- three");
    expect(t.disk.get(PATH1)).not.toContain("* one");
  }

  it("adopts a file whose edit was already routed", async () => {
    const t = await handEdited();
    expect((await syncMirror(t.deps, t.input)).imported).toBe(1);
    t.publish();
    const report = await syncMirror(t.deps, t.input);
    expect(report).toMatchObject({ imported: 0, updated: 0, attention: [] });
    expect(t.disk.get(PATH1)).toBe(t.mine);
    expect(t.edits).toHaveLength(1);
    await expectAdopted(t, PATH1, t.mine);
  });

  it("adopts on the first pass, without routing an op", async () => {
    const t = await handEdited();
    t.publish();
    const report = await syncMirror(t.deps, t.input);
    expect(report).toMatchObject({ imported: 0, updated: 0, attention: [] });
    expect(t.edits).toEqual([]);
    await expectAdopted(t, PATH1, t.mine);
  });

  it("adopts a moved and edited file, keeping its spelling on the way back", async () => {
    const t = await handEdited();
    t.publish();
    t.disk.delete(PATH1);
    t.disk.set("workspace/elsewhere.md", t.mine);
    const report = await syncMirror(t.deps, t.input);
    expect(report).toMatchObject({ imported: 0, attention: [] });
    expect(t.edits).toEqual([]);
    expect([...t.disk.keys()]).toEqual([PATH1]);
    await expectAdopted(t, PATH1, t.mine);
  });

  it("writes a server metadata change over an adopted file", async () => {
    const t = await handEdited();
    t.publish();
    await syncMirror(t.deps, t.input);
    const report = await syncMirror(t.deps, {
      ...t.input,
      docs: [{ ...d1, status: "published" }],
    });
    expect(report.updated).toBe(1);
    expect(t.disk.get(PATH1)).toContain("status: published");
  });

  const rejected: [string, (mine: string) => string][] = [
    ["an edited title", (mine) => mine.replace('title: "Doc 1"', "title: Renamed")],
    ["an edited status", (mine) => mine.replace("status: draft", "status: published")],
    ["added tags", (mine) => mine.replace("status: draft", "status: draft\ntags: [mine]")],
    ["a removed field", (mine) => mine.replace("status: draft\n", "")],
    ["an unknown YAML field", (mine) => mine.replace("status: draft", "status: draft\nx: 1")],
    ["removed frontmatter", (mine) => mine.replace(/^---\n[\s\S]*?\n---\n/, "")],
    ["changed marks", (mine) => mine.replace("* two", "* **two**")],
  ];
  it.each(rejected)("does not adopt %s", async (_name, change) => {
    const t = await handEdited();
    const mine = change(t.mine);
    expect(mine).not.toBe(t.mine);
    t.disk.set(PATH1, mine);
    t.publish();
    await syncMirror(t.deps, t.input);
    expect(t.disk.get(PATH1)).toBe(mine);
    expect(t.manifest.get(ID1)).toMatchObject({
      syncedBodyRev: 3,
      syncedContentHash: sha(t.exported),
    });
  });

  it("does not adopt unsupported Markdown", async () => {
    const t = await handEdited();
    const mine = `${t.mine}\n<div>raw</div>\n`;
    t.disk.set(PATH1, mine);
    t.publish();
    const report = await syncMirror(t.deps, t.input);
    expect(report.attention.map((item) => item.reason)).toEqual(["importError"]);
    expect(t.disk.get(PATH1)).toBe(mine);
    expect(t.manifest.get(ID1)?.syncedBodyRev).toBe(3);
  });

  it("does not adopt while offline", async () => {
    const t = await handEdited();
    t.publish();
    t.setOffline(true);
    await syncMirror(t.deps, t.input);
    expect(t.disk.get(PATH1)).toBe(t.mine);
    expect(t.manifest.get(ID1)?.syncedBodyRev).toBe(3);
  });

  it("does not adopt a different file at a path the manifest does not know", async () => {
    const t = await handEdited();
    t.publish();
    t.manifest.clear();
    const report = await syncMirror(t.deps, t.input);
    expect(report.attention.map((item) => item.reason)).toContain("pathTaken");
    expect(t.disk.get(PATH1)).toBe(t.mine);
    expect(t.manifest.size).toBe(0);
  });

  it("never marks an edit made while the pass ran as clean", async () => {
    const t = await handEdited();
    t.publish();
    const later = `${t.mine}\ntyped during the pass\n`;
    const fetchBody = t.deps.server.fetchBody;
    t.deps.server.fetchBody = async (docId) => {
      t.disk.set(PATH1, later);
      return fetchBody(docId);
    };
    await syncMirror(t.deps, t.input);
    t.deps.server.fetchBody = fetchBody;
    expect(t.disk.get(PATH1)).toBe(later);
    expect(t.manifest.get(ID1)?.syncedContentHash).not.toBe(sha(later));
    const report = await syncMirror(t.deps, t.input);
    expect(report.imported).toBe(1);
    expect(t.edits.at(-1)).toMatchObject({ baseRev: 4 });
    expect(t.disk.get(PATH1)).toBe(later);
  });

  it("writes no manifest row for a scope purged while the pass ran", async () => {
    const t = await handEdited();
    t.publish();
    let puts = 0;
    const put = t.deps.manifest.put;
    t.deps.manifest.put = async (entry) => {
      puts += 1;
      await put(entry);
    };
    t.deps.isScopeActive = async () => false;
    await syncMirror(t.deps, t.input);
    expect(puts).toBe(0);
    expect(t.edits).toEqual([]);
  });
});

describe("syncMirror: adoption compares with the server's document, not its Markdown", () => {
  /** A mirrored doc, its file rewritten by hand, and the server moved to `published`. */
  async function rewritten(mine: (exported: string) => string, published: unknown) {
    const t = setup([d1], { [ID1]: { rev: 3, content: body("one") } });
    await syncMirror(t.deps, t.input);
    const exported = t.disk.get(PATH1)!;
    const file = mine(exported);
    t.disk.set(PATH1, file);
    t.server.set(ID1, { rev: 4, content: published });
    return { ...t, exported, file };
  }

  it("routes a wiki link the server holds only as literal text", async () => {
    const t = await rewritten((text) => text.replace("one", "[[RMK-1]]"), body("[[RMK-1]]"));
    const report = await syncMirror(t.deps, t.input);
    expect(report.imported).toBe(1);
    expect(t.edits[0]?.contentJson).toContain('"wikiLink"');
    expect(t.manifest.get(ID1)).toMatchObject({
      syncedBodyRev: 3,
      syncedContentHash: sha(t.exported),
    });
    await syncMirror(t.deps, t.input);
    expect(t.manifest.get(ID1)?.syncedBodyRev).toBe(3);
    expect(t.disk.get(PATH1)).toBe(t.file);
  });

  it("never marks a file the importer refuses as clean, even when it equals the export", async () => {
    // A code block in the recording language exports a fence that does not read back.
    const published = {
      type: "doc",
      content: [
        {
          type: "codeBlock",
          attrs: { language: "rumik-recording" },
          content: [{ type: "text", text: "not a recording" }],
        },
      ],
    };
    const t = await rewritten(
      (text) => text.replace("one", "```rumik-recording\nnot a recording\n```"),
      published,
    );
    expect(t.file).toBe(codec.exportMarkdown(d1, published));
    const report = await syncMirror(t.deps, t.input);
    expect(report.attention.map((item) => item.reason)).toEqual(["importError"]);
    expect(t.manifest.get(ID1)).toMatchObject({
      syncedBodyRev: 3,
      syncedContentHash: sha(t.exported),
    });
    t.server.set(ID1, { rev: 5, content: body("later") });
    expect((await syncMirror(t.deps, t.input)).updated).toBe(0);
    expect(t.disk.get(PATH1)).toBe(t.file);
  });

  const recording = {
    type: "doc",
    content: [
      {
        type: "codeBlock",
        attrs: { language: "rumik-recording" },
        content: [{ type: "text", text: "not a recording" }],
      },
    ],
  };

  it.each([
    ["the importer refuses", "```rumik-recording\nnot a recording\n```", recording, "importError"],
    ["whose literal text reads back as a wiki link", "\\[\\[RMK-1]]", body("[[RMK-1]]"), null],
  ])(
    "with an empty manifest, never adopts a byte-identical file %s",
    async (_name, mine, published, refusal) => {
      const t = await rewritten((text) => text.replace("one", mine), published);
      expect(t.file).toBe(codec.exportMarkdown(d1, published));
      t.manifest.clear();
      const report = await syncMirror(t.deps, t.input);
      expect(report.attention.map((item) => item.reason)).toEqual(
        refusal === null ? ["pathTaken"] : [refusal, "pathTaken"],
      );
      expect(t.manifest.get(ID1)).toBeUndefined();
      t.server.set(ID1, { rev: 5, content: body("later") });
      expect((await syncMirror(t.deps, t.input)).updated).toBe(0);
      expect(t.disk.get(PATH1)).toBe(t.file);
    },
  );

  it("adopts past what an editor stores and Markdown cannot write", async () => {
    const published = {
      type: "doc",
      content: [para("one"), { type: "paragraph" }, para("two"), { type: "paragraph" }],
    };
    const t = await rewritten((text) => text.replace("one\n", "one\n\n\ntwo\n"), published);
    const report = await syncMirror(t.deps, t.input);
    expect(report).toMatchObject({ imported: 0, updated: 0, attention: [] });
    expect(t.manifest.get(ID1)?.syncedBodyRev).toBe(4);
    expect(t.disk.get(PATH1)).toBe(t.file);
  });

  it("leaves one file when a moved file is edited while the pass runs", async () => {
    const t = await rewritten((text) => text.replace("one", "one\n\n\ntwo"), body("one", "two"));
    t.disk.delete(PATH1);
    t.disk.set("workspace/elsewhere.md", t.file);
    const later = `${t.file}\ntyped during the pass\n`;
    const fetchBody = t.deps.server.fetchBody;
    t.deps.server.fetchBody = async (docId) => {
      t.disk.set("workspace/elsewhere.md", later);
      return fetchBody(docId);
    };
    await syncMirror(t.deps, t.input);
    t.deps.server.fetchBody = fetchBody;
    expect([...t.disk]).toEqual([["workspace/elsewhere.md", later]]);
    const report = await syncMirror(t.deps, t.input);
    expect(report.attention).toEqual([]);
    expect(report.imported).toBe(1);
    expect([...t.disk]).toEqual([["workspace/elsewhere.md", later]]);
  });
});

describe("syncMirror: baseContentJson", () => {
  it("sends baseContentJson when the server body is still at baseRev, including a body-less doc", async () => {
    const t = setup([d1], { [ID1]: { rev: 3, content: body("original") } });
    await syncMirror(t.deps, t.input);
    t.disk.set(PATH1, t.disk.get(PATH1)!.replace("original", "edited"));
    await syncMirror(t.deps, t.input);
    expect(t.edits).toHaveLength(1);
    expect(JSON.parse(t.edits[0]!.baseContentJson!)).toEqual(body("original"));

    // A doc with no body yet whose server still has no body sends the empty doc as base.
    const emptyDoc = setup([d1], {});
    await syncMirror(emptyDoc.deps, emptyDoc.input);
    emptyDoc.disk.set(PATH1, `${emptyDoc.disk.get(PATH1)!}first text\n`);
    await syncMirror(emptyDoc.deps, emptyDoc.input);
    expect(emptyDoc.edits).toHaveLength(1);
    expect(emptyDoc.edits[0]!.baseRev).toBe(0);
    expect(JSON.parse(emptyDoc.edits[0]!.baseContentJson!)).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
  });

  it("omits baseContentJson when offline, when the server moved on, or when the op would pass 950,000 bytes", async () => {
    // Server moved on.
    const moved = setup([d1], { [ID1]: { rev: 3, content: body("original") } });
    await syncMirror(moved.deps, moved.input);
    moved.disk.set(PATH1, moved.disk.get(PATH1)!.replace("original", "edited"));
    moved.server.set(ID1, { rev: 4, content: body("teammate") });
    await syncMirror(moved.deps, moved.input);
    expect(moved.edits).toHaveLength(1);
    expect(moved.edits[0]!.baseContentJson).toBeUndefined();

    // Offline.
    const off = setup([d1], { [ID1]: { rev: 3, content: body("original") } });
    await syncMirror(off.deps, off.input);
    off.disk.set(PATH1, off.disk.get(PATH1)!.replace("original", "edited offline"));
    off.setOffline(true);
    await syncMirror(off.deps, off.input);
    expect(off.edits).toHaveLength(1);
    expect(off.edits[0]!.baseContentJson).toBeUndefined();

    // Combined contentJson + baseContentJson past 950,000 bytes (each ~485 KiB, under 512 KiB).
    const bigText = "a".repeat(485_000);
    const large = setup([d1], { [ID1]: { rev: 1, content: body(bigText) } });
    await syncMirror(large.deps, large.input);
    large.disk.set(PATH1, large.disk.get(PATH1)!.replace("aaaa", "bbbb"));
    await syncMirror(large.deps, large.input);
    expect(large.edits).toHaveLength(1);
    expect(large.edits[0]!.baseContentJson).toBeUndefined();
  });
});
