// One pass of the desktop `.md` mirror (Layer 7.6, Decision 4 and the AC11 alignment of the Docs bank).
//
// The mirror is a folder of Markdown files, one per doc of a warm scope, that a person may edit
// with any editor. A pass does two things and never destroys either side's work:
//
//   - a file edited since it was exported becomes an op of the member's private changeset
//     (`source: "file"`), based on the revision the file was exported from. Nothing is written to
//     the doc itself, and a file whose doc moved on since (a conflict) is routed the same way, so
//     the member decides at publish time;
//   - a doc whose file was not edited is (re)written from the server's body; an edited file is
//     never overwritten, and a deleted one is written back.
//
// The filesystem, the manifest, the server and the changeset sit behind ports: the desktop wires
// them to the Rust jail (`mirror_*` commands), the replica and the outbox. Markdown conversion and
// classification are a port too (`@rumik/markdown`), so this layer imports nothing but the domain.
import { mirrorPathOf, mirrorScopeDir, mirrorTeamHintPath } from "@rumik/domain/docs";
import type { DocFolderRow, DocRow } from "@rumik/domain/docs";

/** A scanned file; both hashes are SHA-256 hex. */
export type MirrorFile = {
  path: string;
  content: string;
  /** Hash of the raw bytes. */
  fileHash: string;
  /** Hash of the content with CRLF to LF and a leading BOM removed. */
  contentHash: string;
};

/** One mirrored doc, as the manifest remembers it. */
export type MirrorEntry = {
  docId: string;
  scopeKey: string;
  relPath: string;
  /** The `bodies.rev` the file was exported from: the base of any edit made to it. */
  syncedBodyRev: number | null;
  /** Hash of the exported content: a file that still hashes to it has no edit. */
  syncedContentHash: string;
  /** Hash of the raw bytes last written, or last routed to a changeset as an edit. */
  lastFileHash: string;
  lastSyncedAt: number | null;
};

export type MirrorFs = {
  scan(): Promise<{ files: MirrorFile[]; skipped: { path: string; reason: string }[] }>;
  /** `expectedFileHash` is the raw hash the file must have now; `null` means it must not exist. */
  write(
    path: string,
    content: string,
    expectedFileHash: string | null,
  ): Promise<{ fileHash: string; contentHash: string }>;
  remove(path: string, expectedFileHash: string): Promise<void>;
  /** Moves a file aside under `conflicts/`; returns where it went. */
  quarantine(path: string): Promise<string | null>;
  writeTeamHint(path: string, name: string): Promise<void>;
};

export type MirrorManifest = {
  list(): Promise<MirrorEntry[]>;
  put(entry: MirrorEntry): Promise<void>;
  delete(docId: string): Promise<void>;
};

/** What `classifyMirrorScan` (`@rumik/markdown`) returns for one file; structurally the same type. */
export type MirrorClassification =
  | { kind: "unchanged"; path: string; documentId: string }
  | {
      kind: "edit";
      path: string;
      documentId: string;
      baseRev: number;
      doc: { content: unknown };
    }
  | {
      kind: "conflict";
      path: string;
      documentId: string;
      baseRev: number;
      headRev: number;
      doc: { content: unknown };
    }
  | {
      kind: "rename";
      fromPath: string;
      toPath: string;
      documentId: string;
      baseRev: number;
      doc: { content: unknown };
      changed: boolean;
    }
  | { kind: "deleted"; path: string; documentId: string }
  | { kind: "unknownBase"; path: string; claimedId: string; doc: { content: unknown } }
  | { kind: "newDocument"; path: string; doc: { content: unknown } }
  | { kind: "importError"; path: string; line: number; construct: string };

export type MirrorCodec = {
  classify(input: {
    manifest: { path: string; documentId: string; exportedRev: number; contentHash: string }[];
    files: { path: string; content: string }[];
    heads: ReadonlyMap<string, number>;
    hash: (content: string) => string;
  }): MirrorClassification[];
  /** The file text of a doc: its frontmatter (with the id), then the body. */
  exportMarkdown(doc: DocRow, content: unknown): string;
  /**
   * A file text as the raw frontmatter block (unknown keys included) and the ProseMirror body, or
   * `null` when the importer cannot read it.
   */
  parse(content: string): { frontmatter: string | null; content: unknown } | null;
  /** Whether a parsed body is the server's stored document, compared as documents. */
  sameBody(parsed: unknown, stored: unknown): boolean;
};

export type MirrorServer = {
  /** The doc's current body, or `null` when it has none yet. Rejects when offline. */
  fetchBody(docId: string): Promise<{ rev: number; content: unknown } | null>;
};

export type FileEditInput = {
  docId: string;
  /** The doc's scope: the op's `targetScopeKey`. */
  scopeKey: string;
  /** The `bodies.rev` the file was exported from. */
  baseRev: number;
  /** The whole edited body as ProseMirror JSON text, the shape a doc op's patch takes. */
  contentJson: string;
  /** The server body at `baseRev` when known at import time, for three-way merge if the revision is later pruned. */
  baseContentJson?: string;
  /** The raw hash of the file the edit was read from. */
  fileHash: string;
};

export type MirrorChangeset = {
  /** Appends one `update` doc op to the member's open private changeset (created with source `file`). */
  appendFileEdit(input: FileEditInput): Promise<void>;
};

export type MirrorDeps = {
  fs: MirrorFs;
  manifest: MirrorManifest;
  codec: MirrorCodec;
  server: MirrorServer;
  changeset: MirrorChangeset;
  now(): number;
  /**
   * True while the replica still holds the scope. A pass reads the docs once and then works for a
   * while: a scope purged meanwhile must not get a new file, manifest row or `.team-name` back.
   * Left out, every scope counts as active.
   */
  isScopeActive?(scopeKey: string): Promise<boolean>;
};

export type MirrorInput = {
  /** Every doc of the warm scopes in the replica. */
  docs: readonly DocRow[];
  folders: readonly DocFolderRow[];
  /** Team name by id, for the `.team-name` hint. */
  teamNames: ReadonlyMap<string, string>;
};

export type MirrorAttentionReason =
  /** The file was edited from an older revision than the server's: routed to the changeset anyway. */
  | "conflict"
  /** A `drafts/` file was edited; a private draft cannot be a changeset target, so it stays as is. */
  | "draftReadOnly"
  /** A file with no doc id: creating a doc from a file is not built. */
  | "newDocument"
  /** A file that claims a doc this mirror does not hold. */
  | "unknownBase"
  /** A file with Markdown the importer does not support. */
  | "importError"
  /** The file's doc was deleted from the mirror; it was written back. */
  | "restored"
  /** The doc left the mirror (archived, scope gone) while its file held an edit: moved to `conflicts/`. */
  | "quarantined"
  /** A path is occupied by a file this mirror did not write. */
  | "pathTaken"
  /** The file was not read (too large, unreadable, a symlink). */
  | "skipped"
  | "error";

export type MirrorAttention = {
  reason: MirrorAttentionReason;
  path: string;
  docId?: string;
  detail?: string;
};

export type MirrorReport = {
  /** Docs written for the first time. */
  exported: number;
  /** Files rewritten from a newer body or moved to a new path. */
  updated: number;
  /** File edits routed to the changeset. */
  imported: number;
  /** Files written back after the person deleted them. */
  restored: number;
  /** Files removed or moved aside because their doc left the mirror. */
  retired: number;
  attention: MirrorAttention[];
  at: number;
};

const EMPTY_BODY = { type: "doc", content: [{ type: "paragraph" }] };
const CONCURRENCY = 4;
/** A doc op's body, as JSON text: the same bound the editor's own save enforces. */
const MAX_CONTENT_BYTES = 512 * 1024;
/** Convex caps a changeset op row (body + base body + envelope) at 950,000 bytes. */
const MAX_CHANGESET_OP_BYTES = 950_000;
const OP_ENVELOPE_BYTES = 4_096;

/** What the Rust jail says when a conditional write meets a file it did not expect. */
const PATH_TAKEN = /changed since it was last mirrored/i;

const normalize = (text: string): string => text.replace(/\r\n/g, "\n").replace(/^﻿/, "");

function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return "Unknown error";
}

async function mapLimit<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
}

/**
 * Runs one pass. It never throws for a single doc or file: a failure is an `attention` entry and
 * the rest of the mirror carries on. It rejects only when the scan or the manifest cannot be read.
 */
export async function syncMirror(deps: MirrorDeps, input: MirrorInput): Promise<MirrorReport> {
  const { fs, manifest, codec, server, changeset } = deps;
  const report: MirrorReport = {
    exported: 0,
    updated: 0,
    imported: 0,
    restored: 0,
    retired: 0,
    attention: [],
    at: deps.now(),
  };
  const attend = (item: MirrorAttention) => report.attention.push(item);

  const [scan, entries] = await Promise.all([fs.scan(), manifest.list()]);
  for (const skipped of scan.skipped) {
    attend({ reason: "skipped", path: skipped.path, detail: skipped.reason });
  }

  const files = new Map(scan.files.map((file) => [file.path, file]));
  const byDoc = new Map(entries.map((entry) => [entry.docId, { ...entry }]));
  const desired = new Map<string, { doc: DocRow; path: string }>();
  for (const doc of input.docs) {
    if (doc.archivedAt !== undefined) continue;
    const path = mirrorPathOf(doc, input.folders);
    if (path !== null) desired.set(doc.id, { doc, path });
  }

  // 1. The files a person edited: classify them against the manifest.
  // The head of each doc that may be edited: its file differs, or it is gone from its place (it
  // may have been moved and edited). The bodies stay in `fetched`, so step 2 does not read them again.
  const heads = new Map<string, number>();
  const fetched = new Map<string, { rev: number; content: unknown } | null>();
  await mapLimit(
    entries.filter((entry) => {
      const file = files.get(entry.relPath);
      return file === undefined || file.contentHash !== entry.syncedContentHash;
    }),
    async (entry) => {
      try {
        const body = await server.fetchBody(entry.docId);
        fetched.set(entry.docId, body);
        if (body !== null) heads.set(entry.docId, body.rev);
      } catch {
        // Offline: no head, so the edit is classified against its own base (never a false conflict).
      }
    },
  );

  const hashes = new Map(scan.files.map((file) => [normalize(file.content), file.contentHash]));
  const results = codec.classify({
    manifest: entries.map((entry) => ({
      path: entry.relPath,
      documentId: entry.docId,
      exportedRev: entry.syncedBodyRev ?? 0,
      contentHash: entry.syncedContentHash,
    })),
    files: scan.files.map((file) => ({ path: file.path, content: file.content })),
    heads,
    hash: (content) => {
      const hash = hashes.get(content);
      if (hash === undefined) throw new Error("Mirror scan: a file was classified without a hash");
      return hash;
    },
  });

  /**
   * Whether a file says what the server holds, however it is spelled: the frontmatter the mirror
   * would write, unknown and reordered keys included, and the stored body itself. An unreadable
   * file equals nothing.
   */
  const sameDocument = (doc: DocRow, stored: unknown, onDisk: string): boolean => {
    const file = codec.parse(normalize(onDisk));
    const exported = codec.parse(codec.exportMarkdown(doc, EMPTY_BODY));
    return (
      file !== null &&
      exported !== null &&
      file.frontmatter === exported.frontmatter &&
      codec.sameBody(file.content, stored)
    );
  };

  /** An edited file the server already agrees with (it was published) is clean again. */
  const adopt = async (entry: MirrorEntry, file: MirrorFile): Promise<boolean> => {
    const doc = desired.get(entry.docId)?.doc;
    // No fetched body (offline): there is nothing to compare with.
    if (doc === undefined || !fetched.has(entry.docId)) return false;
    const body = fetched.get(entry.docId) ?? null;
    try {
      if (!sameDocument(doc, body?.content ?? EMPTY_BODY, file.content)) return false;
      if (deps.isScopeActive !== undefined && !(await deps.isScopeActive(doc.scopeKey))) {
        return true;
      }
      // The hashes of the scanned bytes: a write made since then still reads as an edit.
      const next = {
        ...entry,
        scopeKey: doc.scopeKey,
        syncedBodyRev: body?.rev ?? 0,
        syncedContentHash: file.contentHash,
        lastFileHash: file.fileHash,
        lastSyncedAt: deps.now(),
      };
      await manifest.put(next);
      byDoc.set(entry.docId, next);
    } catch (error) {
      attend({ reason: "error", path: file.path, docId: entry.docId, detail: messageOf(error) });
    }
    return true;
  };

  const importEdit = async (
    entry: MirrorEntry,
    file: MirrorFile,
    edit: { baseRev: number; doc: { content: unknown }; headRev?: number },
  ) => {
    // Before the dedup below: a routed file that was published since is adopted, not skipped.
    if (await adopt(entry, file)) return;
    // The doc's scope now: a draft that was published is a team doc, whatever its file remembers.
    const scopeKey = desired.get(entry.docId)?.doc.scopeKey ?? entry.scopeKey;
    if (mirrorScopeDir(scopeKey)?.kind === "drafts") {
      attend({ reason: "draftReadOnly", path: file.path, docId: entry.docId });
      return;
    }
    // A doc that left the mirror (archived): its edited file is moved aside below, not imported.
    if (!desired.has(entry.docId)) return;
    // The same file was already routed: a pass is idempotent and never appends twice.
    if (file.fileHash === entry.lastFileHash) return;
    const contentJson = JSON.stringify(edit.doc.content);
    const encoder = new TextEncoder();
    const contentBytes = encoder.encode(contentJson).length;
    if (contentBytes > MAX_CONTENT_BYTES) {
      attend({
        reason: "error",
        path: file.path,
        docId: entry.docId,
        detail: "The edited document is larger than 512 KiB.",
      });
      return;
    }
    // Keep the base body when the server is still at the revision this file started from (including
    // a body-less doc that still has no body), as long as the op stays under Convex's 950 KB cap.
    let baseContentJson: string | undefined;
    if (fetched.has(entry.docId)) {
      const remote = fetched.get(entry.docId) ?? null;
      if ((remote?.rev ?? 0) === edit.baseRev) {
        const candidate = JSON.stringify(remote?.content ?? EMPTY_BODY);
        if (
          contentBytes + encoder.encode(candidate).length + OP_ENVELOPE_BYTES <=
          MAX_CHANGESET_OP_BYTES
        ) {
          baseContentJson = candidate;
        }
      }
    }
    try {
      await changeset.appendFileEdit({
        docId: entry.docId,
        scopeKey,
        baseRev: edit.baseRev,
        contentJson,
        ...(baseContentJson === undefined ? {} : { baseContentJson }),
        fileHash: file.fileHash,
      });
    } catch (error) {
      attend({ reason: "error", path: file.path, docId: entry.docId, detail: messageOf(error) });
      return;
    }
    const next = { ...entry, lastFileHash: file.fileHash };
    byDoc.set(entry.docId, next);
    report.imported += 1;
    try {
      await manifest.put(next);
    } catch (error) {
      // The edit is queued; without the hash the next pass queues it once more (at-least-once).
      attend({ reason: "error", path: file.path, docId: entry.docId, detail: messageOf(error) });
    }
    if (edit.headRev !== undefined) {
      attend({
        reason: "conflict",
        path: file.path,
        docId: entry.docId,
        detail: `Edited from revision ${edit.baseRev}; the server is at ${edit.headRev}.`,
      });
    }
  };

  for (const result of results) {
    switch (result.kind) {
      case "unchanged":
      case "deleted":
        break;
      case "edit":
      case "conflict": {
        const entry = byDoc.get(result.documentId);
        const file = files.get(result.path);
        if (entry === undefined || file === undefined) break;
        await importEdit(entry, file, {
          baseRev: result.baseRev,
          doc: result.doc,
          ...(result.kind === "conflict" ? { headRev: result.headRev } : {}),
        });
        break;
      }
      case "rename": {
        const entry = byDoc.get(result.documentId);
        const file = files.get(result.toPath);
        if (entry === undefined || file === undefined) break;
        // The person moved the file: follow it. Unedited, it is moved back to its place below.
        const moved = { ...entry, relPath: result.toPath };
        byDoc.set(entry.docId, moved);
        try {
          await manifest.put(moved);
        } catch (error) {
          attend({
            reason: "error",
            path: result.toPath,
            docId: entry.docId,
            detail: messageOf(error),
          });
          break;
        }
        if (result.changed) {
          const head = heads.get(entry.docId);
          await importEdit(moved, file, {
            baseRev: result.baseRev,
            doc: result.doc,
            // Any other head, a restored older one too: the file was edited from a revision the
            // server no longer has (the same rule as `classifyMirrorScan`).
            ...(head !== undefined && head !== result.baseRev ? { headRev: head } : {}),
          });
        }
        break;
      }
      case "unknownBase":
        // A file at the exact path of a doc the manifest does not know yet: step 2 adopts it when
        // it holds the export, or reports the path as taken. One report, not two.
        if (!byDoc.has(result.claimedId) && desired.get(result.claimedId)?.path === result.path) {
          break;
        }
        attend({ reason: "unknownBase", path: result.path, detail: result.claimedId });
        break;
      case "newDocument":
        attend({ reason: "newDocument", path: result.path });
        break;
      case "importError":
        attend({
          reason: "importError",
          path: result.path,
          detail: `line ${result.line}: ${result.construct}`,
        });
        break;
    }
  }

  // 2. The docs of the mirror: write what is new or newer, never over an edit.
  const exportOne = async ({ doc, path }: { doc: DocRow; path: string }) => {
    const entry = byDoc.get(doc.id);
    try {
      const cached = fetched.get(doc.id);
      const body = cached !== undefined ? cached : await server.fetchBody(doc.id);
      // The scope may have been purged since this pass read the docs: write nothing for it.
      if (deps.isScopeActive !== undefined && !(await deps.isScopeActive(doc.scopeKey))) return;
      const rev = body?.rev ?? 0;
      const text = codec.exportMarkdown(doc, body?.content ?? EMPTY_BODY);
      const stamp = deps.now();
      const remember = async (
        at: string,
        hashesOf: { fileHash: string; contentHash: string },
      ): Promise<void> =>
        manifest.put({
          docId: doc.id,
          scopeKey: doc.scopeKey,
          relPath: at,
          syncedBodyRev: rev,
          syncedContentHash: hashesOf.contentHash,
          lastFileHash: hashesOf.fileHash,
          lastSyncedAt: stamp,
        });

      if (entry === undefined) {
        const existing = files.get(path);
        if (
          existing !== undefined &&
          normalize(existing.content) === normalize(text) &&
          // An export that does not read back as the stored body is not the server's document.
          sameDocument(doc, body?.content ?? EMPTY_BODY, existing.content)
        ) {
          // Already on disk, identical (the mirror was turned off and on again, or the manifest was
          // cleared): adopt the file instead of calling it a taken path.
          await remember(path, existing);
          return;
        }
        await remember(path, await fs.write(path, text, null));
        report.exported += 1;
        return;
      }
      const file = files.get(entry.relPath);
      if (file === undefined) {
        // The person deleted it: write it back at its place, never delete the doc.
        await remember(path, await fs.write(path, text, null));
        report.restored += 1;
        attend({ reason: "restored", path, docId: doc.id });
        return;
      }
      // Edited: never written over. Step 1 alone adopts it, so a file the importer refuses, or one
      // that only looks like the export, is never marked clean.
      if (file.contentHash !== entry.syncedContentHash) return;
      // Unedited: follow the server. A change of letter case alone stays where it is: on a
      // case-insensitive disk the new spelling is the same file, and a conditional create fails.
      const target = path.toLowerCase() === entry.relPath.toLowerCase() ? entry.relPath : path;
      // An adopted file spells the same doc its own way: it keeps that until a newer revision.
      const ownSpelling =
        rev === entry.syncedBodyRev &&
        normalize(text) !== normalize(file.content) &&
        sameDocument(doc, body?.content ?? EMPTY_BODY, file.content);
      if (target !== entry.relPath) {
        const written = await fs.write(target, ownSpelling ? file.content : text, null);
        try {
          await fs.remove(entry.relPath, file.fileHash);
        } catch (error) {
          // Edited since the scan: the old file stays and the copy goes, so there are never two.
          await fs.remove(target, written.fileHash);
          throw error;
        }
        await remember(target, written);
        report.updated += 1;
      } else if (!ownSpelling && normalize(text) !== normalize(file.content)) {
        await remember(target, await fs.write(target, text, file.fileHash));
        report.updated += 1;
      } else if (rev !== entry.syncedBodyRev) {
        await remember(target, file);
      }
    } catch (error) {
      const detail = messageOf(error);
      attend({
        reason: PATH_TAKEN.test(detail) ? "pathTaken" : "error",
        path,
        docId: doc.id,
        detail,
      });
    }
  };
  await mapLimit([...desired.values()], exportOne);

  // 3. The docs that left the mirror: remove a clean file, move an edited one aside.
  for (const entry of byDoc.values()) {
    if (desired.has(entry.docId)) continue;
    const file = files.get(entry.relPath);
    try {
      if (file !== undefined) {
        const clean = file.contentHash === entry.syncedContentHash;
        if (clean) {
          await fs.remove(entry.relPath, file.fileHash);
        } else {
          const moved = await fs.quarantine(entry.relPath);
          attend({
            reason: "quarantined",
            path: entry.relPath,
            docId: entry.docId,
            ...(moved === null ? {} : { detail: moved }),
          });
        }
        report.retired += 1;
      }
      await manifest.delete(entry.docId);
    } catch (error) {
      attend({
        reason: "error",
        path: entry.relPath,
        docId: entry.docId,
        detail: messageOf(error),
      });
    }
  }

  // 4. A label for each team directory, so a person can tell the ids apart.
  const hinted = new Set<string>();
  for (const { doc } of desired.values()) {
    const teamId = mirrorScopeDir(doc.scopeKey)?.teamId;
    if (teamId === undefined || hinted.has(teamId)) continue;
    hinted.add(teamId);
    const name = input.teamNames.get(teamId);
    const hint = mirrorTeamHintPath(teamId);
    if (name === undefined || hint === null) continue;
    try {
      if (deps.isScopeActive !== undefined && !(await deps.isScopeActive(doc.scopeKey))) continue;
      await fs.writeTeamHint(hint, name);
    } catch {
      // A label only: a failure to write it must not fail the pass.
    }
  }

  return report;
}
