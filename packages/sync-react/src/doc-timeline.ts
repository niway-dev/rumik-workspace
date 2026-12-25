import { makeFunctionReference, type FunctionReference } from "convex/server";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  draftEntry,
  isTimelineEntryExpired,
  mergeTimeline,
  type DocTimelineDraftVersion,
  type DocTimelineEntry,
  type DocTimelineRevision,
} from "@rumik/domain/docs";
import type { DocCollabClient } from "./ot/doc-collab-api";

export type DocTimelineClient = Pick<DocCollabClient, "query" | "watchQuery">;

type Page<T> = { page: T[]; isDone: boolean; continueCursor: string };

type ListRef<T> = FunctionReference<
  "query",
  "public",
  { workspaceId: string; docId: string; cursor: string | null },
  Page<T>
>;

const ref = {
  list: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; cursor: string | null },
    Page<DocTimelineRevision>
  >("docs:listDocRevisions"),
  get: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; revisionId: string },
    { revision: DocTimelineRevision; content: unknown }
  >("docs:getDocRevision"),
  listDrafts: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; cursor: string | null },
    Page<DocTimelineDraftVersion>
  >("changesets:listDocDraftVersions"),
  getDraft: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; versionId: string },
    { contentJson: string }
  >("changesets:getDocDraftVersion"),
};

/** The longest wait a timer takes; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

type Listed<T> = {
  /** `null` until the first page arrives. */
  items: T[] | null;
  hasMore: boolean;
  loadingMore: boolean;
  failed: boolean;
};

const NOTHING: Listed<never> = { items: null, hasMore: false, loadingMore: false, failed: false };

type PageWatch<T> = {
  cursor: string | null;
  stop(): void;
  page?: Page<T>;
  /** This subscription has answered; until then `page` is the one of the cursor it replaced. */
  fresh: boolean;
};

/**
 * Watches the pages of one list of a document. Each page follows the cursor of the one before it,
 * and is watched again when a new item moves that cursor.
 */
function watchPages<T extends { id: string }>(
  client: DocTimelineClient,
  list: ListRef<T>,
  scope: { workspaceId: string; docId: string },
  emit: (listed: Listed<T>) => void,
) {
  const watches: PageWatch<T>[] = [];
  let wanted = 1;
  let stopped = false;
  let failed = false;

  const publish = () => {
    if (stopped) return;
    const seen = new Set<string>();
    const items: T[] = [];
    let last: Page<T> | undefined;
    for (const watch of watches) {
      if (watch.page === undefined) break;
      last = watch.page;
      for (const item of watch.page.page) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
    }
    const hasMore = last !== undefined && !last.isDone;
    emit({
      items: watches[0]?.page === undefined ? null : items,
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
    const watch: PageWatch<T> = { cursor, stop: () => {}, fresh: false };
    if (replaced?.page !== undefined) watch.page = replaced.page;
    watches[index] = watch;
    const watched = client.watchQuery(list, { ...scope, cursor });
    const read = () => {
      if (stopped || watches[index] !== watch) return;
      let page: Page<T> | undefined;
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
  entry: DocTimelineEntry;
  /** `expired`: a closed draft whose text stopped being recoverable while it was open here. */
  status: "loading" | "ready" | "error" | "expired";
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
  entries: readonly DocTimelineEntry[];
  /** The published versions are listed, the member's own drafts could not load. */
  draftsFailed: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore(): void;
  /** Loads again what failed. */
  retry(): void;
  selected: DocTimelineSelection | null;
  select(entry: DocTimelineEntry | null): void;
  retryVersion(): void;
  goingBack: boolean;
  outcome: GoBackOutcome | null;
  goBack(): void;
};

function useWatchedPages<T extends { id: string }>(
  client: DocTimelineClient,
  list: ListRef<T>,
  { workspaceId, docId }: { workspaceId: string; docId: string },
  watching: boolean,
) {
  const key = `${workspaceId}|${docId}`;
  const [listed, setListed] = useState<Listed<T> & { key: string }>({ ...NOTHING, key });
  const [attempt, setAttempt] = useState(0);
  const pages = useRef<ReturnType<typeof watchPages<T>> | null>(null);
  useEffect(() => {
    if (!watching) return;
    const watch = watchPages(client, list, { workspaceId, docId }, (next) =>
      setListed({ ...next, key }),
    );
    pages.current = watch;
    return () => {
      pages.current = null;
      watch.stop();
    };
  }, [client, list, workspaceId, docId, key, watching, attempt]);
  const current: Listed<T> = listed.key === key ? listed : NOTHING;
  return {
    ...current,
    loadMore: () => pages.current?.loadMore(),
    restart: () => setAttempt((count) => count + 1),
  };
}

/** Draws again at `at`, so what expires then leaves the screen. */
function useRedrawAt(at: number | undefined): () => void {
  const [tick, setTick] = useState(0);
  const redraw = useCallback(() => setTick((count) => count + 1), []);
  useEffect(() => {
    if (at === undefined) return;
    const timer = setTimeout(redraw, Math.min(at - Date.now(), MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [at, tick, redraw]);
  return redraw;
}

/**
 * A document's published versions and the member's own draft versions, newest first, by page. Only
 * metadata is listed; a version's text is loaded when it is selected. It reads the server, so it
 * needs a connection.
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
  const scope = { workspaceId, docId };
  const published = useWatchedPages(client, ref.list, scope, watching);
  const drafts = useWatchedPages(client, ref.listDrafts, scope, watching);

  const [picked, setPicked] = useState<{ key: string; entry: DocTimelineEntry } | null>(null);
  const kept = open && picked?.key === key ? picked.entry : null;
  // What the list says now wins: the draft may have closed since the entry was opened.
  const listedVersion =
    kept?.type === "draft" ? drafts.items?.find((version) => version.id === kept.id) : undefined;
  const entry = listedVersion === undefined ? kept : draftEntry(listedVersion);

  const now = Date.now();
  const expired = entry !== null && isTimelineEntryExpired(entry, now);
  const expiries = [
    ...(drafts.items ?? []).map((version) => version.expiresAt),
    entry?.type === "draft" ? entry.version.expiresAt : undefined,
  ].filter((at): at is number => at !== undefined && at > now);
  const redraw = useRedrawAt(watching && expiries.length > 0 ? Math.min(...expiries) : undefined);

  const merged = mergeTimeline(
    { items: published.items ?? [], hasMore: published.hasMore },
    // A list that failed cannot be asked for more, so it holds nothing back.
    { items: drafts.items ?? [], hasMore: !drafts.failed && drafts.hasMore },
    now,
  );

  const hasMore = merged.waitingOn.published || merged.waitingOn.drafts;
  const loadingMore = published.loadingMore || drafts.loadingMore;
  const loadMore = () => {
    if (merged.waitingOn.published) published.loadMore();
    if (merged.waitingOn.drafts) drafts.loadMore();
  };

  // Pages of expired drafts show nothing: look further back until there is something to show. Each
  // amount loaded asks once, so a page that fails is not asked for in a loop.
  const loaded = (published.items?.length ?? 0) + (drafts.items?.length ?? 0);
  const nothingShown = watching && merged.entries.length === 0 && hasMore && !loadingMore;
  const askedAt = useRef<string | null>(null);
  useEffect(() => {
    if (!nothingShown || askedAt.current === `${key}|${loaded}`) return;
    askedAt.current = `${key}|${loaded}`;
    loadMore();
  });
  useEffect(() => {
    if (!watching) askedAt.current = null;
  }, [watching]);

  // A version never changes, so its text is kept once it arrived.
  const [text, setText] = useState<{ id: string; failed: boolean; content?: unknown } | null>(null);
  const [textAttempt, setTextAttempt] = useState(0);
  const entryId = entry?.id;
  const entryType = entry?.type;
  const haveText = text !== null && text.id === entryId && !text.failed;
  useEffect(() => {
    if (entryId === undefined || !online || haveText || expired) return;
    let stale = false;
    setText(null);
    const read =
      entryType === "draft"
        ? client
            .query(ref.getDraft, { workspaceId, docId, versionId: entryId })
            .then((result): unknown => JSON.parse(result.contentJson))
        : client
            .query(ref.get, { workspaceId, docId, revisionId: entryId })
            .then((result) => result.content);
    read.then(
      (content) => {
        if (!stale) setText({ id: entryId, failed: false, content });
      },
      () => {
        if (!stale) setText({ id: entryId, failed: true });
      },
    );
    return () => {
      stale = true;
    };
  }, [client, workspaceId, docId, entryId, entryType, online, haveText, expired, textAttempt]);

  let selected: DocTimelineSelection | null = null;
  if (entry !== null) {
    if (expired) selected = { entry, status: "expired" };
    else if (text === null || text.id !== entry.id) selected = { entry, status: "loading" };
    else if (text.failed) selected = { entry, status: "error" };
    else selected = { entry, status: "ready", content: text.content };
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
    if (expired) forget();
  }, [expired, forget]);
  useEffect(() => {
    if (!open) setPicked(null);
  }, [open]);
  const select = useCallback(
    (next: DocTimelineEntry | null) => {
      forget();
      setPicked(next === null ? null : { key, entry: next });
    },
    [forget, key],
  );

  const goBack = () => {
    if (selected?.status !== "ready" || !online || goingRef.current !== null) return;
    const target = selected.entry;
    // The timer that hides it may not have run yet, after the computer slept.
    if (isTimelineEntryExpired(target, Date.now())) return redraw();
    const going = {};
    goingRef.current = going;
    const wanted = () => goingRef.current === going && !isTimelineEntryExpired(target, Date.now());
    setGoing(true);
    setResult(null);
    void goBackToVersion(editor(), selected.content, wanted)
      .catch((): GoBackOutcome => "refused")
      .then((outcome) => {
        if (goingRef.current !== going) return;
        goingRef.current = null;
        setGoing(false);
        if (outcome === undefined) return redraw();
        setResult({ key, outcome });
        if (outcome === "done") setPicked(null);
      });
  };

  return {
    status: !online
      ? "offline"
      : published.failed
        ? "error"
        : published.items === null || (drafts.items === null && !drafts.failed)
          ? "loading"
          : "ready",
    entries: merged.entries,
    draftsFailed: drafts.failed,
    hasMore,
    loadingMore,
    loadMore,
    retry: () => {
      if (published.failed) published.restart();
      if (drafts.failed) drafts.restart();
    },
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
