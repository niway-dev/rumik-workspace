import { act, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  draftEntry,
  publishedEntry,
  type DocTimelineDraftVersion,
  type DocTimelineEntry,
  type DocTimelineRevision,
} from "@rumik/domain/docs";
import { goBackToVersion, useDocTimeline } from "../index";
import type { DocTimelineClient, TimelineEditor } from "../index";

const revision = (id: string): DocTimelineRevision => ({
  id,
  createdAt: 1_000,
  author: { kind: "member", id: "ana" },
  source: "save",
});

const version = (id: string, savedAt: number, expiresAt?: number): DocTimelineDraftVersion => ({
  id,
  kind: expiresAt === undefined ? "checkpoint" : "discarded",
  savedAt,
  ...(expiresAt === undefined ? {} : { expiresAt }),
});

type Page<T = DocTimelineRevision> = { page: T[]; isDone: boolean; continueCursor: string };

const pageOf = <T,>(items: T[], next?: string): Page<T> => ({
  page: items,
  isDone: next === undefined,
  continueCursor: next ?? "end",
});

const page = (ids: string[], next?: string) => pageOf(ids.map(revision), next);

const LISTS = {
  revisions: "docs:listDocRevisions",
  drafts: "changesets:listDocDraftVersions",
} as const;

/** A server that answers each watched page when the test says so. The member has no drafts. */
function server() {
  const answers = new Map<string, unknown>([[`${LISTS.drafts}|null`, pageOf([])]]);
  const listeners = new Map<string, Set<() => void>>();
  const query = vi.fn(async (ref: never, args: { revisionId: string; versionId: string }) =>
    getFunctionName(ref) === "changesets:getDocDraftVersion"
      ? { contentJson: JSON.stringify({ text: `draft ${args.versionId}` }) }
      : {
          revision: revision(args.revisionId),
          content: { text: `text of ${args.revisionId}` },
        },
  );
  const watchQuery = vi.fn((ref: never, args: { cursor: string | null }) => {
    const key = `${getFunctionName(ref)}|${args.cursor}`;
    return {
      onUpdate(listener: () => void) {
        const set = listeners.get(key) ?? new Set();
        listeners.set(key, set.add(listener));
        return () => void set.delete(listener);
      },
      localQueryResult() {
        const answer = answers.get(key);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };
  });
  const answerList = (list: string, cursor: string | null, value: unknown) => {
    const key = `${list}|${cursor}`;
    answers.set(key, value);
    act(() => {
      for (const listener of listeners.get(key) ?? []) listener();
    });
  };
  const watchedOf = (list: string) =>
    [...listeners]
      .filter(([key, set]) => key.startsWith(`${list}|`) && set.size > 0)
      .map(([key]) => key.slice(list.length + 1))
      .map((cursor) => (cursor === "null" ? null : cursor));
  return {
    client: { query, watchQuery } as unknown as DocTimelineClient,
    query,
    watchQuery,
    answer: (cursor: string | null, value: Page | Error | undefined) =>
      answerList(LISTS.revisions, cursor, value),
    drafts: (cursor: string | null, value: Page<DocTimelineDraftVersion> | Error | undefined) =>
      answerList(LISTS.drafts, cursor, value),
    watched: () => watchedOf(LISTS.revisions),
    watchedDrafts: () => watchedOf(LISTS.drafts),
    listings: (list: keyof typeof LISTS) =>
      watchQuery.mock.calls.filter(([ref]) => getFunctionName(ref) === LISTS[list]).length,
  };
}

const editorOf = (flushed: "clean" | "saved" | "blocked", takes = true) => {
  const calls: string[] = [];
  const editor: TimelineEditor = {
    flush: async () => {
      calls.push("flush");
      return flushed;
    },
    replaceContent: (content) => {
      calls.push(`replace ${JSON.stringify(content)}`);
      return takes;
    },
  };
  return { editor, calls };
};

function timeline(
  host = server(),
  initial: { open?: boolean; online?: boolean; docId?: string } = {},
  editor: TimelineEditor | null = editorOf("clean").editor,
) {
  const view = renderHook(
    (props: { open?: boolean; online?: boolean; docId?: string }) =>
      useDocTimeline({
        client: host.client,
        workspaceId: "w1",
        docId: props.docId ?? "d1",
        online: props.online ?? true,
        open: props.open ?? true,
        editor: () => editor,
      }),
    { initialProps: initial },
  );
  return { host, view };
}

const ids = (entries: readonly DocTimelineEntry[]) => entries.map((entry) => entry.id);
const published = (id: string) => publishedEntry(revision(id));

describe("useDocTimeline", () => {
  it("loads nothing while closed or offline", () => {
    const { host, view } = timeline(server(), { open: false });
    expect(host.watchQuery).not.toHaveBeenCalled();
    view.rerender({ online: false });
    expect(view.result.current.status).toBe("offline");
    expect(host.watchQuery).not.toHaveBeenCalled();
    view.rerender({});
    expect(view.result.current.status).toBe("loading");
    expect(host.watched()).toEqual([null]);
    expect(host.watchedDrafts()).toEqual([null]);
  });

  it("lists by page, lists metadata only, and loads more from the cursor", () => {
    const { host, view } = timeline();
    host.answer(null, page(["c", "b"], "p2"));
    expect(view.result.current.status).toBe("ready");
    expect(view.result.current.hasMore).toBe(true);
    expect(host.watched()).toEqual([null]);
    act(() => view.result.current.loadMore());
    expect(view.result.current.loadingMore).toBe(true);
    host.answer("p2", page(["a"]));
    expect(ids(view.result.current.entries)).toEqual(["c", "b", "a"]);
    expect(view.result.current.hasMore).toBe(false);
    expect(view.result.current.loadingMore).toBe(false);
    expect(host.query).not.toHaveBeenCalled();
  });

  it("follows the cursor a new revision moves, without dropping the older entries", () => {
    const { host, view } = timeline();
    host.answer(null, page(["c", "b"], "p2"));
    act(() => view.result.current.loadMore());
    host.answer("p2", page(["a"]));
    host.answer(null, page(["d", "c"], "p3"));
    // The old second page is kept until the new cursor answers.
    expect(ids(view.result.current.entries)).toEqual(["d", "c", "a"]);
    expect(host.watched()).toEqual([null, "p3"]);
    host.answer("p3", page(["b", "a"]));
    expect(ids(view.result.current.entries)).toEqual(["d", "c", "b", "a"]);
  });

  it("says a failed load and starts over on retry", () => {
    const host = server();
    const { view } = timeline(host);
    host.answer(null, new Error("Server Error"));
    expect(view.result.current.status).toBe("error");
    host.answer(null, page(["a"]));
    expect(view.result.current.status).toBe("ready");
    host.answer(null, new Error("Server Error"));
    act(() => view.result.current.retry());
    expect(host.listings("revisions")).toBe(2);
    expect(host.listings("drafts")).toBe(1);
  });

  it("keeps the loaded pages when an older one fails, and asks for it again", () => {
    const { host, view } = timeline();
    host.answer(null, page(["b"], "p2"));
    act(() => view.result.current.loadMore());
    host.answer("p2", new Error("Server Error"));
    expect(view.result.current.status).toBe("ready");
    expect(ids(view.result.current.entries)).toEqual(["b"]);
    expect(view.result.current.loadingMore).toBe(false);
    expect(view.result.current.hasMore).toBe(true);

    host.answer("p2", page(["a"]));
    act(() => view.result.current.loadMore());
    expect(ids(view.result.current.entries)).toEqual(["b", "a"]);
  });

  it("opens on the list again after it is closed on a version", () => {
    const { view } = timeline();
    act(() => view.result.current.select(published("a")));
    expect(view.result.current.selected).not.toBeNull();
    view.rerender({ open: false });
    view.rerender({ open: true });
    expect(view.result.current.selected).toBeNull();
  });

  it("stops watching when closed and does not show another document's entries", () => {
    const { host, view } = timeline();
    host.answer(null, page(["a"]));
    expect(view.result.current.entries).toHaveLength(1);
    host.answer(null, undefined);
    view.rerender({ docId: "d2" });
    for (const call of host.watchQuery.mock.calls.slice(-2)) {
      expect(call[1]).toEqual({ workspaceId: "w1", docId: "d2", cursor: null });
    }
    expect(view.result.current.status).toBe("loading");
    expect(view.result.current.entries).toEqual([]);
    view.rerender({ open: false });
    expect(host.watched()).toEqual([]);
    expect(host.watchedDrafts()).toEqual([]);
  });

  it("loads a version's text only when it is selected", async () => {
    const { host, view } = timeline();
    host.answer(null, page(["b", "a"]));
    expect(host.query).not.toHaveBeenCalled();
    act(() => view.result.current.select(published("a")));
    expect(view.result.current.selected?.status).toBe("loading");
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
    expect(view.result.current.selected?.content).toEqual({ text: "text of a" });
    expect(host.query).toHaveBeenCalledTimes(1);
  });

  it("says a version that could not load and tries it again", async () => {
    const host = server();
    host.query.mockRejectedValueOnce(new Error("NOT_FOUND"));
    const { view } = timeline(host);
    act(() => view.result.current.select(published("a")));
    await waitFor(() => expect(view.result.current.selected?.status).toBe("error"));
    act(() => view.result.current.retryVersion());
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
  });

  it("goes back by saving what is typed, then replacing the editor's content", async () => {
    const { editor, calls } = editorOf("saved");
    const { view } = timeline(server(), {}, editor);
    act(() => view.result.current.select(published("a")));
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
    await act(async () => view.result.current.goBack());
    expect(calls).toEqual(["flush", 'replace {"text":"text of a"}']);
    expect(view.result.current.outcome).toBe("done");
    expect(view.result.current.selected).toBeNull();
  });

  it("keeps the selection and says why when the typed text cannot be saved", async () => {
    const { editor, calls } = editorOf("blocked");
    const { view } = timeline(server(), {}, editor);
    act(() => view.result.current.select(published("a")));
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
    await act(async () => view.result.current.goBack());
    expect(calls).toEqual(["flush"]);
    expect(view.result.current.outcome).toBe("blocked");
    expect(view.result.current.selected?.status).toBe("ready");
  });
});

describe("going back while the typed text is being saved", () => {
  const stalled = async () => {
    const { editor, calls } = editorOf("saved");
    let saved = () => {};
    editor.flush = () => new Promise((resolve) => (saved = () => resolve("saved")));
    const { view } = timeline(server(), {}, editor);
    act(() => view.result.current.select(published("a")));
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
    act(() => view.result.current.goBack());
    expect(view.result.current.goingBack).toBe(true);
    return { calls, view, finish: () => act(async () => saved()) };
  };

  it.each([
    ["the panel closes", { open: false }],
    ["the document changes", { docId: "d2" }],
    ["the connection drops", { online: false }],
  ])("replaces nothing when %s", async (_name, change) => {
    const { calls, view, finish } = await stalled();
    view.rerender(change);
    await finish();
    expect(calls).toEqual([]);
    expect(view.result.current.goingBack).toBe(false);
    expect(view.result.current.outcome).toBeNull();
  });

  it("replaces nothing when the member returns to the list", async () => {
    const { calls, view, finish } = await stalled();
    act(() => view.result.current.select(null));
    await finish();
    expect(calls).toEqual([]);
  });

  it("does not repeat the result after the panel is closed and opened", async () => {
    const { view, finish } = await stalled();
    await finish();
    expect(view.result.current.outcome).toBe("done");
    view.rerender({ open: false });
    view.rerender({ open: true });
    expect(view.result.current.outcome).toBeNull();
  });
});

describe("goBackToVersion", () => {
  it("reports an editor that is gone or does not take the content", async () => {
    expect(await goBackToVersion(null, {})).toBe("refused");
    expect(await goBackToVersion(editorOf("clean", false).editor, {})).toBe("refused");
    expect(await goBackToVersion(editorOf("clean").editor, {})).toBe("done");
  });
});

describe("useDocTimeline with the member's draft versions", () => {
  const at = (id: string, createdAt: number): DocTimelineRevision => ({
    ...revision(id),
    createdAt,
  });

  it("waits for both lists before it shows either", () => {
    const host = server();
    host.drafts(null, undefined);
    const { view } = timeline(host);
    host.answer(null, page(["a"]));
    expect(view.result.current.status).toBe("loading");
    host.drafts(null, pageOf([version("v", 2_000)]));
    expect(view.result.current.status).toBe("ready");
    expect(ids(view.result.current.entries)).toEqual(["v", "a"]);
  });

  it("holds back older entries until the list that limits loads its next page", () => {
    const { host, view } = timeline();
    host.answer(null, pageOf([at("p1", 80), at("p2", 40), at("p3", 10)]));
    host.drafts(null, pageOf([version("v1", 90), version("v2", 50)], "d2"));
    expect(ids(view.result.current.entries)).toEqual(["v1", "p1", "v2"]);
    expect(view.result.current.hasMore).toBe(true);

    act(() => view.result.current.loadMore());
    expect(view.result.current.loadingMore).toBe(true);
    expect(host.watched()).toEqual([null]);
    host.drafts("d2", pageOf([version("v3", 20)]));
    expect(ids(view.result.current.entries)).toEqual(["v1", "p1", "v2", "p2", "v3", "p3"]);
    expect(view.result.current.hasMore).toBe(false);
    expect(view.result.current.loadingMore).toBe(false);
  });

  it("asks only for older published versions when those are what limits", () => {
    const { host, view } = timeline();
    host.answer(null, pageOf([at("p1", 80)], "r2"));
    host.drafts(null, pageOf([version("v1", 90), version("v2", 50)]));
    expect(ids(view.result.current.entries)).toEqual(["v1", "p1"]);
    act(() => view.result.current.loadMore());
    expect(host.watched()).toEqual([null, "r2"]);
    expect(host.watchedDrafts()).toEqual([null]);
    host.answer("r2", pageOf([at("p2", 60)]));
    expect(ids(view.result.current.entries)).toEqual(["v1", "p1", "p2", "v2"]);
  });

  it("keeps the loaded draft versions when an older page of them fails", () => {
    const { host, view } = timeline();
    host.answer(null, pageOf([at("p1", 80)]));
    host.drafts(null, pageOf([version("v1", 90)], "d2"));
    act(() => view.result.current.loadMore());
    host.drafts("d2", new Error("Server Error"));
    expect(view.result.current.draftsFailed).toBe(false);
    expect(ids(view.result.current.entries)).toEqual(["v1"]);
    expect(view.result.current.hasMore).toBe(true);
  });

  it("shows the published versions when the drafts cannot load, and retries only those", () => {
    const host = server();
    host.drafts(null, new Error("Server Error"));
    const { view } = timeline(host);
    host.answer(null, page(["a"]));
    expect(view.result.current.status).toBe("ready");
    expect(view.result.current.draftsFailed).toBe(true);
    expect(ids(view.result.current.entries)).toEqual(["a"]);
    expect(view.result.current.hasMore).toBe(false);

    act(() => view.result.current.retry());
    expect(host.listings("drafts")).toBe(2);
    expect(host.listings("revisions")).toBe(1);
    host.drafts(null, pageOf([version("v", 2_000)]));
    expect(view.result.current.draftsFailed).toBe(false);
    expect(ids(view.result.current.entries)).toEqual(["v", "a"]);
  });

  it("reads a draft version's text from the drafts, and goes back to it as a normal edit", async () => {
    const { editor, calls } = editorOf("clean");
    const { host, view } = timeline(server(), {}, editor);
    act(() => view.result.current.select(draftEntry(version("v", 1))));
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
    expect(view.result.current.selected?.content).toEqual({ text: "draft v" });
    expect(host.query.mock.calls.map(([ref, args]) => [getFunctionName(ref), args])).toEqual([
      ["changesets:getDocDraftVersion", { workspaceId: "w1", docId: "d1", versionId: "v" }],
    ]);
    await act(async () => view.result.current.goBack());
    expect(calls).toEqual(["flush", 'replace {"text":"draft v"}']);
    expect(view.result.current.outcome).toBe("done");
  });
});

describe("useDocTimeline when a closed draft expires", () => {
  const NOW = 1_000_000;
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => void vi.useRealTimers());

  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  async function opened(editor: TimelineEditor = editorOf("clean").editor) {
    const host = server();
    const { view } = timeline(host, {}, editor);
    host.answer(null, page(["a"]));
    host.drafts(null, pageOf([version("v", 2_000, NOW + 5_000)]));
    act(() => view.result.current.select(view.result.current.entries[0]!));
    await pass(0);
    return { host, view };
  }

  it("drops it from the list and says the open one expired, at that moment", async () => {
    const { editor, calls } = editorOf("clean");
    const { view } = await opened(editor);
    await pass(4_999);
    expect(view.result.current.selected?.status).toBe("ready");
    expect(ids(view.result.current.entries)).toEqual(["v", "a"]);

    await pass(1);
    expect(view.result.current.selected?.status).toBe("expired");
    expect(view.result.current.selected?.content).toBeUndefined();
    expect(ids(view.result.current.entries)).toEqual(["a"]);
    await act(async () => view.result.current.goBack());
    expect(calls).toEqual([]);
  });

  it("does not go back when the clock passed it before the screen noticed", async () => {
    const { editor, calls } = editorOf("clean");
    const { view } = await opened(editor);
    // A computer that slept: the time moved and no timer ran.
    vi.setSystemTime(NOW + 6_000);
    await act(async () => view.result.current.goBack());
    expect(calls).toEqual([]);
    expect(view.result.current.selected?.status).toBe("expired");
  });

  it("calls going back off when it expires while the typed text is being saved", async () => {
    const { editor, calls } = editorOf("saved");
    let saved = () => {};
    editor.flush = () => new Promise((resolve) => (saved = () => resolve("saved")));
    const { view } = await opened(editor);
    act(() => view.result.current.goBack());
    expect(view.result.current.goingBack).toBe(true);
    await pass(5_000);
    await act(async () => saved());
    expect(calls).toEqual([]);
    expect(view.result.current.goingBack).toBe(false);
    expect(view.result.current.outcome).toBeNull();
  });

  it("expires the open version of a draft that closed after it was opened", async () => {
    const { host, view } = await opened();
    host.drafts(null, pageOf([version("v", 2_000)]));
    act(() => view.result.current.select(view.result.current.entries[0]!));
    await pass(10_000);
    expect(view.result.current.selected?.status).toBe("ready");
    host.drafts(null, pageOf([version("v", 2_000, NOW + 20_000)]));
    await pass(10_000);
    expect(view.result.current.selected?.status).toBe("expired");
  });

  it("looks further back when a whole page expired, once per page", () => {
    const { host, view } = timeline();
    const gone = (id: string, savedAt: number) => version(id, savedAt, Date.now() - 1);
    host.answer(null, page(["a"]));
    host.drafts(null, pageOf([gone("v3", 9_000)], "d2"));
    expect(host.watchedDrafts()).toEqual([null, "d2"]);
    host.drafts("d2", new Error("Server Error"));
    expect(view.result.current.hasMore).toBe(true);
    expect(host.listings("drafts")).toBe(2);

    host.drafts("d2", pageOf([gone("v2", 8_000)], "d3"));
    act(() => view.result.current.loadMore());
    host.drafts("d3", pageOf([gone("v1", 7_000)]));
    expect(view.result.current.entries.map((entry) => entry.id)).toEqual(["a"]);
    expect(view.result.current.hasMore).toBe(false);
  });

  it("asks for no text of one that already expired", async () => {
    const host = server();
    const { view } = timeline(host);
    act(() => view.result.current.select(draftEntry(version("old", 1, NOW))));
    await pass(0);
    expect(view.result.current.selected?.status).toBe("expired");
    expect(host.query).not.toHaveBeenCalled();
  });
});
