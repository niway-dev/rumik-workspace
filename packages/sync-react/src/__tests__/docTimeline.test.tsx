import { act, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import type { DocTimelineRevision } from "@rumik/domain/docs";
import { goBackToVersion, useDocTimeline } from "../index";
import type { DocTimelineClient, TimelineEditor } from "../index";

const revision = (id: string): DocTimelineRevision => ({
  id,
  createdAt: 1_000,
  author: { kind: "member", id: "ana" },
  source: "save",
});

type Page = { page: DocTimelineRevision[]; isDone: boolean; continueCursor: string };

const page = (ids: string[], next?: string): Page => ({
  page: ids.map(revision),
  isDone: next === undefined,
  continueCursor: next ?? "end",
});

/** A server that answers each watched page when the test says so. */
function server() {
  const answers = new Map<string | null, Page | Error>();
  const listeners = new Map<string | null, Set<() => void>>();
  const query = vi.fn(async (_ref: unknown, args: { revisionId: string }) => ({
    revision: revision(args.revisionId),
    content: { text: `text of ${args.revisionId}` },
  }));
  const watchQuery = vi.fn((ref: never, args: { cursor: string | null }) => {
    expect(getFunctionName(ref)).toBe("docs:listDocRevisions");
    return {
      onUpdate(listener: () => void) {
        const set = listeners.get(args.cursor) ?? new Set();
        listeners.set(args.cursor, set.add(listener));
        return () => void set.delete(listener);
      },
      localQueryResult() {
        const answer = answers.get(args.cursor);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };
  });
  return {
    client: { query, watchQuery } as unknown as DocTimelineClient,
    query,
    watchQuery,
    answer(cursor: string | null, value: Page | Error) {
      answers.set(cursor, value);
      act(() => {
        for (const listener of listeners.get(cursor) ?? []) listener();
      });
    },
    watched: () => [...listeners].filter(([, set]) => set.size > 0).map(([cursor]) => cursor),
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

const ids = (revisions: readonly DocTimelineRevision[]) => revisions.map((entry) => entry.id);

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
    expect(ids(view.result.current.revisions)).toEqual(["c", "b", "a"]);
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
    expect(ids(view.result.current.revisions)).toEqual(["d", "c", "a"]);
    expect(host.watched()).toEqual([null, "p3"]);
    host.answer("p3", page(["b", "a"]));
    expect(ids(view.result.current.revisions)).toEqual(["d", "c", "b", "a"]);
  });

  it("says a failed load and starts over on retry", () => {
    const host = server();
    const { view } = timeline(host);
    host.answer(null, new Error("Server Error"));
    expect(view.result.current.status).toBe("error");
    host.answer(null, page(["a"]));
    expect(view.result.current.status).toBe("ready");
    act(() => view.result.current.retry());
    expect(host.watchQuery).toHaveBeenCalledTimes(2);
  });

  it("stops watching when closed and does not show another document's entries", () => {
    const { host, view } = timeline();
    host.answer(null, page(["a"]));
    view.rerender({ docId: "d2" });
    // d2's first page has the same cursor, so this fake answers it at once with what it holds.
    expect(host.watchQuery).toHaveBeenLastCalledWith(expect.anything(), {
      workspaceId: "w1",
      docId: "d2",
      cursor: null,
    });
    view.rerender({ open: false });
    expect(host.watched()).toEqual([]);
  });

  it("loads a version's text only when it is selected", async () => {
    const { host, view } = timeline();
    host.answer(null, page(["b", "a"]));
    expect(host.query).not.toHaveBeenCalled();
    act(() => view.result.current.select(revision("a")));
    expect(view.result.current.selected?.status).toBe("loading");
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
    expect(view.result.current.selected?.content).toEqual({ text: "text of a" });
    expect(host.query).toHaveBeenCalledTimes(1);
  });

  it("says a version that could not load and tries it again", async () => {
    const host = server();
    host.query.mockRejectedValueOnce(new Error("NOT_FOUND"));
    const { view } = timeline(host);
    act(() => view.result.current.select(revision("a")));
    await waitFor(() => expect(view.result.current.selected?.status).toBe("error"));
    act(() => view.result.current.retryVersion());
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
  });

  it("goes back by saving what is typed, then replacing the editor's content", async () => {
    const { editor, calls } = editorOf("saved");
    const { view } = timeline(server(), {}, editor);
    act(() => view.result.current.select(revision("a")));
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
    await act(async () => view.result.current.goBack());
    expect(calls).toEqual(["flush", 'replace {"text":"text of a"}']);
    expect(view.result.current.outcome).toBe("done");
    expect(view.result.current.selected).toBeNull();
  });

  it("keeps the selection and says why when the typed text cannot be saved", async () => {
    const { editor, calls } = editorOf("blocked");
    const { view } = timeline(server(), {}, editor);
    act(() => view.result.current.select(revision("a")));
    await waitFor(() => expect(view.result.current.selected?.status).toBe("ready"));
    await act(async () => view.result.current.goBack());
    expect(calls).toEqual(["flush"]);
    expect(view.result.current.outcome).toBe("blocked");
    expect(view.result.current.selected?.status).toBe("ready");
  });
});

describe("goBackToVersion", () => {
  it("reports an editor that is gone or does not take the content", async () => {
    expect(await goBackToVersion(null, {})).toBe("refused");
    expect(await goBackToVersion(editorOf("clean", false).editor, {})).toBe("refused");
    expect(await goBackToVersion(editorOf("clean").editor, {})).toBe("done");
  });
});
