import { makeFunctionReference } from "convex/server";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DocTimelineRevision } from "@rumik/domain/docs";
import type { DocCollabClient } from "./ot/doc-collab-api";

export type DocTimelineClient = Pick<DocCollabClient, "query" | "watchQuery">;

type RevisionPage = {
  page: DocTimelineRevision[];
  isDone: boolean;
  continueCursor: string;
};

const ref = {
  list: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; cursor: string | null },
    RevisionPage
  >("docs:listDocRevisions"),
  get: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; revisionId: string },
    { revision: DocTimelineRevision; content: unknown }
  >("docs:getDocRevision"),
};

type Listed = {
  /** `null` until the first page arrives. */
  revisions: DocTimelineRevision[] | null;
  hasMore: boolean;
  loadingMore: boolean;
  failed: boolean;
};

const NOTHING: Listed = { revisions: null, hasMore: false, loadingMore: false, failed: false };

type PageWatch = {
  cursor: string | null;
  stop(): void;
  page?: RevisionPage;
  /** This subscription has answered; until then `page` is the one of the cursor it replaced. */
  fresh: boolean;
};

/**
 * Watches the pages of a document's published revisions. Each page follows the cursor of the one
 * before it, and is watched again when a new revision moves that cursor.
 */
function watchRevisionPages(
  client: DocTimelineClient,
  scope: { workspaceId: string; docId: string },
  emit: (listed: Listed) => void,
) {
  const watches: PageWatch[] = [];
  let wanted = 1;
  let stopped = false;
  let failed = false;

  const publish = () => {
    if (stopped) return;
    const seen = new Set<string>();
    const revisions: DocTimelineRevision[] = [];
    let last: RevisionPage | undefined;
    for (const watch of watches) {
      if (watch.page === undefined) break;
      last = watch.page;
      for (const revision of watch.page.page) {
        if (seen.has(revision.id)) continue;
        seen.add(revision.id);
        revisions.push(revision);
      }
    }
    const hasMore = last !== undefined && !last.isDone;
    emit({
      revisions: watches[0]?.page === undefined ? null : revisions,
      hasMore,
      loadingMore: watches.length < wanted ? hasMore : watches.some((watch) => !watch.fresh),
      failed,
    });
  };

  const drop = (from: number) => {
    for (const watch of watches.splice(from)) watch.stop();
  };

  const follow = (index: number, cursor: string | null) => {
    const replaced = watches[index];
    replaced?.stop();
    const watch: PageWatch = { cursor, stop: () => {}, fresh: false };
    if (replaced?.page !== undefined) watch.page = replaced.page;
    watches[index] = watch;
    const watched = client.watchQuery(ref.list, { ...scope, cursor });
    const read = () => {
      if (stopped || watches[index] !== watch) return;
      let page: RevisionPage | undefined;
      try {
        page = watched.localQueryResult();
      } catch {
        if (index === 0) failed = true;
        else {
          // The pages before it stay, and `Load more` asks for this one again.
          drop(index);
          wanted = index;
        }
        publish();
        return;
      }
      if (page === undefined) return;
      if (index === 0) failed = false;
      watch.page = page;
      watch.fresh = true;
      sync();
      publish();
    };
    watch.stop = watched.onUpdate(read);
    read();
  };

  /** Makes the watched pages match the cursors and the number of pages asked for. */
  function sync() {
    for (let index = 0; index < wanted; index += 1) {
      let cursor: string | null = null;
      if (index > 0) {
        const before = watches[index - 1]?.page;
        if (before === undefined) return;
        if (before.isDone) {
          drop(index);
          return;
        }
        cursor = before.continueCursor;
      }
      if (watches[index]?.cursor !== cursor) follow(index, cursor);
    }
  }

  sync();
  publish();

  return {
    loadMore() {
      if (watches.length < wanted || watches.some((watch) => !watch.fresh)) return;
      wanted += 1;
      sync();
      publish();
    },
    stop() {
      stopped = true;
      drop(0);
    },
  };
}

export type DocTimelineSelection = {
  revision: DocTimelineRevision;
  status: "loading" | "ready" | "error";
  content?: unknown;
};

/** What going back reports: done, the latest text is not saved, or the editor would not take it. */
export type GoBackOutcome = "done" | "blocked" | "refused";

/** The part of the editor's handle that going back needs. */
export type TimelineEditor = {
  flush(): Promise<"clean" | "saved" | "blocked">;
  replaceContent(content: unknown): boolean;
};

/**
 * Puts an earlier text in the open editor as a normal edit, so it is saved, synced and undone like
 * typing. What is typed is saved first: when it cannot be, nothing is replaced. `undefined` means
 * the member moved on while it was being saved, so nothing was replaced either.
 */
export async function goBackToVersion(
  editor: TimelineEditor | null,
  content: unknown,
  wanted: () => boolean = () => true,
): Promise<GoBackOutcome | undefined> {
  if (editor === null) return "refused";
  const flushed = await editor.flush();
  if (!wanted()) return undefined;
  if (flushed === "blocked") return "blocked";
  return editor.replaceContent(content) ? "done" : "refused";
}

export type UseDocTimelineOptions = {
  client: DocTimelineClient;
  workspaceId: string;
  docId: string;
  online: boolean;
  /** Nothing is loaded while the panel is closed. */
  open: boolean;
  editor(): TimelineEditor | null;
};

export type DocTimeline = {
  status: "loading" | "offline" | "error" | "ready";
  revisions: readonly DocTimelineRevision[];
  hasMore: boolean;
  loadingMore: boolean;
  loadMore(): void;
  retry(): void;
  selected: DocTimelineSelection | null;
  select(revision: DocTimelineRevision | null): void;
  retryVersion(): void;
  goingBack: boolean;
  outcome: GoBackOutcome | null;
  goBack(): void;
};

/**
 * The published versions of a document, by page. Only metadata is listed; a version's text is
 * loaded when it is selected. It reads the server, so it needs a connection.
 */
export function useDocTimeline({
  client,
  workspaceId,
  docId,
  online,
  open,
  editor,
}: UseDocTimelineOptions): DocTimeline {
  const key = `${workspaceId}|${docId}`;
  const watching = open && online;

  const [listed, setListed] = useState<Listed & { key: string }>({ ...NOTHING, key });
  const [attempt, setAttempt] = useState(0);
  const pages = useRef<ReturnType<typeof watchRevisionPages> | null>(null);
  useEffect(() => {
    if (!watching) return;
    const watch = watchRevisionPages(client, { workspaceId, docId }, (next) =>
      setListed({ ...next, key }),
    );
    pages.current = watch;
    return () => {
      pages.current = null;
      watch.stop();
    };
  }, [client, workspaceId, docId, key, watching, attempt]);
  const current: Listed = listed.key === key ? listed : NOTHING;

  const [picked, setPicked] = useState<{ key: string; revision: DocTimelineRevision } | null>(null);
  const revision = open && picked?.key === key ? picked.revision : null;
  // A revision never changes, so its text is kept once it arrived.
  const [text, setText] = useState<{ id: string; failed: boolean; content?: unknown } | null>(null);
  const [textAttempt, setTextAttempt] = useState(0);
  const revisionId = revision?.id;
  const haveText = text !== null && text.id === revisionId && !text.failed;
  useEffect(() => {
    if (revisionId === undefined || !online || haveText) return;
    let stale = false;
    setText(null);
    client.query(ref.get, { workspaceId, docId, revisionId }).then(
      (result) => {
        if (!stale) setText({ id: revisionId, failed: false, content: result.content });
      },
      () => {
        if (!stale) setText({ id: revisionId, failed: true });
      },
    );
    return () => {
      stale = true;
    };
  }, [client, workspaceId, docId, revisionId, online, haveText, textAttempt]);

  let selected: DocTimelineSelection | null = null;
  if (revision !== null) {
    if (text === null || text.id !== revision.id) selected = { revision, status: "loading" };
    else if (text.failed) selected = { revision, status: "error" };
    else selected = { revision, status: "ready", content: text.content };
  }

  const [going, setGoing] = useState(false);
  const goingRef = useRef<object | null>(null);
  const [result, setResult] = useState<{ key: string; outcome: GoBackOutcome } | null>(null);
  const forget = useCallback(() => {
    goingRef.current = null;
    setGoing(false);
    setResult(null);
  }, []);
  // A save can take long: closing the panel, another document or a lost connection calls it off.
  useEffect(() => forget, [forget, key, watching]);
  useEffect(() => {
    if (!open) setPicked(null);
  }, [open]);
  const select = useCallback(
    (next: DocTimelineRevision | null) => {
      forget();
      setPicked(next === null ? null : { key, revision: next });
    },
    [forget, key],
  );

  const goBack = () => {
    if (selected?.status !== "ready" || !online || goingRef.current !== null) return;
    const going = {};
    goingRef.current = going;
    const wanted = () => goingRef.current === going;
    setGoing(true);
    setResult(null);
    void goBackToVersion(editor(), selected.content, wanted)
      .catch((): GoBackOutcome => "refused")
      .then((outcome) => {
        if (outcome === undefined || !wanted()) return;
        goingRef.current = null;
        setGoing(false);
        setResult({ key, outcome });
        if (outcome === "done") setPicked(null);
      });
  };

  return {
    status: !online
      ? "offline"
      : current.failed
        ? "error"
        : current.revisions === null
          ? "loading"
          : "ready",
    revisions: current.revisions ?? [],
    hasMore: current.hasMore,
    loadingMore: current.loadingMore,
    loadMore: () => pages.current?.loadMore(),
    retry: () => setAttempt((count) => count + 1),
    selected,
    select,
    retryVersion: () => {
      setText(null);
      setTextAttempt((count) => count + 1);
    },
    goingBack: going,
    outcome: open && result?.key === key ? result.outcome : null,
    goBack,
  };
}
