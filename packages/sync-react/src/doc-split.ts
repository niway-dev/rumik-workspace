// "Split into documents" for both apps: what the menu item and the dialog show. The server cuts the
// stored body; from here go only block ranges, their headings, ids and titles.
import { useEffect, useRef, useState } from "react";
import { makeFunctionReference } from "convex/server";
import { SPLIT_MIN_SECTIONS, splitSections, splitTitle } from "@rumik/domain/docs";
import type { DocSection } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { containsAttachment } from "@rumik/markdown/attachments";
import type { DocMergeClient } from "./doc-merge-deps";
import { allDocProposalsOf, discardedChangesetsOf, handledMixedDocsOf } from "./doc-proposals";
import { useReplicaRows, useSyncEngine } from "./hooks";
import { serializeOfflineDrafts } from "./offline-drafts";
import { memberRoleOf } from "./roster";
import type { SyncContextValue } from "./sync-context";

const UNPUBLISHED = "Publish or discard your unpublished changes first.";
const CHANGED = "This doc changed. Check the list and try again.";
const UNSAVED = "Save or reload your edits before splitting this doc.";
const TOO_FEW = `This doc needs at least ${SPLIT_MIN_SECTIONS} sections that start with a main heading.`;

export type DocSplitDoc = {
  id: string;
  scopeKey: string;
  access: "write" | "edit" | "view";
  archivedAt?: number;
  otSession?: unknown;
};

export type DocSplitSection = DocSection & {
  title: string;
  /** It names an image or a file, which cannot move to another doc. */
  hasFile: boolean;
};

export type DocSplitChoice = DocSection & { title: string };

export type UseDocSplitOptions = {
  client: DocMergeClient;
  workspaceId: string;
  doc: DocSplitDoc | null | undefined;
  online: boolean;
  memberId: string | undefined;
  /** The mounted editor: its text is saved before anything is read. */
  editor: { current: { flush(): Promise<unknown>; getContent(): unknown } | null };
  /** `useDocPrivateDraft().flushDevice`: in publish mode, typed text first reaches this device. */
  flushDevice(): Promise<void>;
  /** The original was rewritten: the screen loads its new body. */
  onSplit(result: { rev: number; count: number }): void;
};

const ref = {
  getBody: makeFunctionReference<
    "query",
    { workspaceId: string; rootKind: "doc"; rootId: string },
    { rev: number; content: unknown } | null
  >("bodies:getBody"),
  listComments: makeFunctionReference<
    "query",
    { workspaceId: string; rootKind: "doc"; rootId: string },
    { deletedAt?: number }[]
  >("comments:listComments"),
  listDocGrants: makeFunctionReference<"query", { workspaceId: string; docId: string }, unknown[]>(
    "docGrants:listDocGrants",
  ),
  splitDoc: makeFunctionReference<
    "mutation",
    {
      workspaceId: string;
      operationId: string;
      docId: string;
      baseRev: number;
      folderId: string;
      sections: (DocSplitChoice & { docId: string })[];
    },
    { folderId: string; rev: number }
  >("docs:splitDoc"),
};

function sectionsOf(content: unknown): DocSplitSection[] {
  const blocks = (content as { content?: unknown[] } | null)?.content ?? [];
  return splitSections(content).map((section, index) => ({
    ...section,
    title: splitTitle(section.heading, index + 1),
    hasFile: containsAttachment({ type: "doc", content: blocks.slice(section.from, section.to) }),
  }));
}

const sameList = (a: readonly DocSplitSection[], b: readonly DocSplitSection[]) =>
  a.length === b.length &&
  a.every(
    (entry, index) =>
      entry.from === b[index]!.from &&
      entry.to === b[index]!.to &&
      entry.heading === b[index]!.heading,
  );

async function holdsUnpublished(store: SyncContextValue["store"], docId: string) {
  const device = await serializeOfflineDrafts(store, () => store.getOfflineDraft(docId));
  if (device !== null) return true;
  const [changesets, ops, rejected] = await Promise.all([
    store.listRows("changesets"),
    store.listRows("changesetOps"),
    store.listRejected(),
  ]);
  return allDocProposalsOf(
    changesets,
    ops,
    new Set(rejected.map((item) => item.operationId)),
    handledMixedDocsOf(store),
    discardedChangesetsOf(store),
  ).some((entry) => entry.docId === docId);
}

/** The sentence a server refusal carries, which says what to do. */
function refusalOf(error: unknown): string {
  const data = (error as { data?: { message?: unknown } } | null)?.data;
  return typeof data?.message === "string" ? data.message : "Could not split this doc.";
}

type Dialog = {
  docId: string;
  sections?: DocSplitSection[];
  problem?: string;
  hasComments: boolean;
  /** Another team can read the doc; it will not see the new ones. */
  shared: boolean;
  busy: boolean;
};

export function useDocSplit(options: UseDocSplitOptions) {
  const { doc, online, workspaceId, memberId } = options;
  const { store, engine } = useSyncEngine();
  const members = useReplicaRows("members");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /** Bumped on open and close: an answer to an earlier dialog is dropped. */
  const round = useRef(0);
  const latest = useRef(options);
  latest.current = options;
  /** The round whose split the server has: closing that dialog would no longer stop it. */
  const sent = useRef<number | null>(null);

  const docId = doc?.id;
  useEffect(() => {
    round.current += 1;
    setDialog(null);
  }, [docId]);

  const role = memberRoleOf(members?.find((row) => row.id === memberId)?.data.role);
  const disabledReason =
    doc == null
      ? undefined
      : doc.archivedAt !== undefined
        ? "This doc is archived."
        : doc.access !== "write"
          ? "Only people with full access to this doc can change this."
          : !online
            ? "Changing this needs a connection."
            : doc.scopeKey === "ws" && role === "member"
              ? "Splitting creates a folder, and only workspace admins can do that here."
              : undefined;

  /** Saves what is typed, then reads the text the server would cut. A string is why not. */
  const read = async (target: DocSplitDoc) => {
    const { client, editor, flushDevice } = latest.current;
    if ((await editor.current?.flush()) === "blocked") return UNSAVED;
    await flushDevice();
    if (await holdsUnpublished(store, target.id)) return UNPUBLISHED;
    const body = await client.query(ref.getBody, {
      workspaceId,
      rootKind: "doc",
      rootId: target.id,
    });
    // In a live session the stored body is behind what the editor shows.
    const live = latest.current.doc?.otSession !== undefined && editor.current !== null;
    return {
      baseRev: body?.rev ?? 0,
      sections: sectionsOf(live ? editor.current!.getContent() : body?.content),
    };
  };

  const open = async () => {
    if (doc == null) return;
    const mine = ++round.current;
    const patch = (next: Partial<Dialog>) => {
      if (round.current !== mine) return;
      setDialog((current) => (current === null ? null : { ...current, ...next }));
    };
    setDialog({ docId: doc.id, hasComments: false, shared: false, busy: false });
    try {
      const found = await read(doc);
      if (typeof found === "string") return patch({ problem: found });
      if (found.sections.length < SPLIT_MIN_SECTIONS) return patch({ problem: TOO_FEW });
      const { client } = latest.current;
      const [comments, grants] = await Promise.all([
        client.query(ref.listComments, { workspaceId, rootKind: "doc", rootId: doc.id }),
        client.query(ref.listDocGrants, { workspaceId, docId: doc.id }),
      ]);
      patch({
        sections: found.sections,
        hasComments: comments.some((comment) => comment.deletedAt === undefined),
        shared: grants.length > 0,
      });
    } catch (error) {
      patch({ problem: refusalOf(error) });
    }
  };

  const split = async (chosen: DocSplitChoice[]) => {
    const shown = dialog?.sections;
    if (doc == null || shown === undefined || dialog?.busy === true) return;
    const mine = round.current;
    const patch = (next: Partial<Dialog>) => {
      if (round.current !== mine) return;
      setDialog((current) => (current === null ? null : { ...current, ...next }));
    };
    patch({ busy: true, problem: undefined });
    try {
      const found = await read(doc);
      if (typeof found === "string") return patch({ busy: false, problem: found });
      if (!sameList(shown, found.sections)) {
        return patch({ busy: false, problem: CHANGED, sections: found.sections });
      }
      if (round.current !== mine) return;
      sent.current = mine;
      const { rev } = await latest.current.client.mutation(ref.splitDoc, {
        workspaceId,
        operationId: newLogicalId(),
        docId: doc.id,
        baseRev: found.baseRev,
        folderId: newLogicalId(),
        sections: chosen.map((section) => ({ ...section, docId: newLogicalId() })),
      });
      if (round.current === mine) setDialog(null);
      // The screen may show another doc by now, and the revision is not that doc's.
      if (latest.current.doc?.id === doc.id) latest.current.onSplit({ rev, count: chosen.length });
      await engine.syncOnce().catch(() => {});
    } catch (error) {
      patch({ busy: false, problem: refusalOf(error) });
    } finally {
      if (sent.current === mine) sent.current = null;
    }
  };

  const shown = dialog !== null && dialog.docId === doc?.id ? dialog : null;
  return {
    /** For the document menu and the size warning. */
    action: {
      ...(disabledReason === undefined ? {} : { disabledReason }),
      onSplit: () => void open(),
    },
    dialog: {
      open: shown !== null,
      sections: shown?.sections,
      problem: shown?.problem,
      hasComments: shown?.hasComments ?? false,
      shared: shown?.shared ?? false,
      busy: shown?.busy ?? false,
      onOpenChange: (next: boolean) => {
        if (next || (sent.current === round.current && latest.current.online)) return;
        round.current += 1;
        setDialog(null);
      },
      onSplit: (chosen: DocSplitChoice[]) => void split(chosen),
    },
  };
}
