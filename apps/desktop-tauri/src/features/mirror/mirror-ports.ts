import { api } from "@rumik/convex-api/convex/_generated/api";
import type {
  FileEditInput,
  MirrorCodec,
  MirrorFs,
  MirrorManifest,
  MirrorServer,
} from "@rumik/application/docs";
import { docKey } from "@rumik/domain/docs";
import {
  classifyMirrorScan,
  exportDocMarkdown,
  markdownToProsemirror,
  sameMirrorBody,
} from "@rumik/markdown";
import { commands, type MirrorProfileDto } from "@/bindings";
import type { useConvexClient } from "@/features/sync/desktop-sync-provider";

/** The mirror's filesystem: the Rust jail. Every path is checked there again before it is touched. */
export function mirrorFsOf(profile: MirrorProfileDto): MirrorFs {
  return {
    scan: () => commands.mirrorScan(profile),
    write: (path, content, expected) => commands.mirrorWrite(profile, path, content, expected),
    remove: (path, expected) => commands.mirrorRemove(profile, path, expected).then(() => {}),
    quarantine: (path) => commands.mirrorQuarantine(profile, path),
    writeTeamHint: (path, name) => commands.mirrorWriteTeamHint(profile, path, name).then(() => {}),
  };
}

/** The `mirror_manifest` rows of this profile, kept in the replica by the Rust core. */
export function mirrorManifestOf(profile: MirrorProfileDto): MirrorManifest {
  return {
    list: () => commands.mirrorListEntries(profile),
    put: (entry) => commands.mirrorPutEntry(profile, entry).then(() => {}),
    delete: (docId) => commands.mirrorDeleteEntry(profile, docId).then(() => {}),
  };
}

/** Markdown conversion and classification: the shared `@rumik/markdown` code. */
export const mirrorCodec: MirrorCodec = {
  classify: (input) => classifyMirrorScan(input),
  exportMarkdown: (doc, content) =>
    exportDocMarkdown(
      {
        id: doc.id,
        key: docKey(doc.number),
        title: doc.title,
        ...(doc.icon === undefined ? {} : { icon: doc.icon }),
        status: doc.status as "draft" | "in_review" | "published" | "deprecated",
        tags: doc.tags,
      },
      content,
    ),
  parse: (content) => {
    try {
      return markdownToProsemirror(content);
    } catch {
      return null;
    }
  },
  sameBody: sameMirrorBody,
};

/** The server's body of a doc: a live query, online only (a doc body is never in the replica). */
export function mirrorServerOf(
  client: ReturnType<typeof useConvexClient>,
  workspaceId: string,
): MirrorServer {
  return {
    fetchBody: async (docId) =>
      (await client.query(api.bodies.getBody, {
        workspaceId,
        rootKind: "doc",
        rootId: docId,
      })) as { rev: number; content: unknown } | null,
  };
}

/** The `update` op of a doc whose file was edited: the whole body, as the JSON text a doc patch takes. */
export function fileEditOp(input: FileEditInput) {
  return {
    opType: "update" as const,
    targetKind: "doc" as const,
    targetId: input.docId,
    targetScopeKey: input.scopeKey,
    // A body-less doc has no revision to edit from: the server accepts `unknownBase`, never 0.
    ...(input.baseRev >= 1 ? { baseRev: input.baseRev } : { unknownBase: true as const }),
    patch: {
      contentJson: input.contentJson,
      ...(input.baseContentJson === undefined ? {} : { baseContentJson: input.baseContentJson }),
    },
  };
}
