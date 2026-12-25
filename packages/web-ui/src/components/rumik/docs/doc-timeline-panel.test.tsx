import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocTimelineRevision } from "@rumik/domain/docs";
import { expectOverlayContract } from "../../../testing";
import { DocTimelinePanel, type DocTimelinePanelProps } from "./doc-timeline-panel";

afterEach(cleanup);

const MINUTE = 60_000;
const revision = (
  id: string,
  minutesAgo: number,
  author = "ana",
  source: DocTimelineRevision["source"] = "save",
): DocTimelineRevision => ({
  id,
  createdAt: 1_000_000_000 - minutesAgo * MINUTE,
  author: { kind: "member", id: author },
  source,
});

const content = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

type Options = Partial<Omit<DocTimelinePanelProps, "timeline">> & {
  status?: DocTimelinePanelProps["timeline"]["status"];
  revisions?: DocTimelineRevision[];
  hasMore?: boolean;
  outcome?: DocTimelinePanelProps["timeline"]["outcome"];
  goingBack?: boolean;
};

/** The panel with the selection a real timeline would hold. */
function host(options: Options = {}) {
  const calls = { loadMore: vi.fn(), retry: vi.fn(), goBack: vi.fn(), onClose: vi.fn() };
  const { status = "ready", revisions = [revision("a", 0)], hasMore = false } = options;
  function Host({ entries }: { entries: DocTimelineRevision[] }) {
    const [picked, setPicked] = useState<DocTimelineRevision | null>(null);
    return (
      <DocTimelinePanel
        canGoBack
        memberNames={new Map([["ana", "Ana Ruiz"]])}
        formatTime={(at) => `t${(1_000_000_000 - at) / MINUTE}`}
        onClose={calls.onClose}
        {...options}
        timeline={{
          status,
          revisions: entries,
          hasMore,
          loadingMore: false,
          loadMore: calls.loadMore,
          retry: calls.retry,
          selected:
            picked === null
              ? null
              : { revision: picked, status: "ready", content: content(`text of ${picked.id}`) },
          select: setPicked,
          retryVersion: () => {},
          goingBack: options.goingBack ?? false,
          outcome: options.outcome ?? null,
          goBack: calls.goBack,
        }}
      />
    );
  }
  const view = render(<Host entries={revisions} />);
  return {
    calls,
    user: userEvent.setup(),
    showEntries: (entries: DocTimelineRevision[]) => view.rerender(<Host entries={entries} />),
  };
}

const goBackButton = () => screen.queryByRole("button", { name: "Go back to this version" });

describe("DocTimelinePanel states", () => {
  it("says it is loading", () => {
    host({ status: "loading", revisions: [] });
    expect(screen.getByRole("status").textContent).toBe("Loading the timeline…");
  });

  it("says there is nothing yet", () => {
    host({ revisions: [] });
    expect(screen.getByText("No published versions yet.")).toBeDefined();
  });

  it("says it needs a connection and lists nothing", () => {
    host({ status: "offline" });
    expect(screen.getByRole("status").textContent).toBe("The timeline needs a connection.");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("says it could not load and offers to try again", async () => {
    const { user, calls } = host({ status: "error", revisions: [] });
    expect(screen.getByRole("alert").textContent).toContain("The timeline could not load.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(calls.retry).toHaveBeenCalledOnce();
  });

  it("offers the older page", async () => {
    const { user, calls } = host({ hasMore: true });
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(calls.loadMore).toHaveBeenCalledOnce();
  });
});

describe("DocTimelinePanel entries", () => {
  it("shows the time, author and origin, and a former member by that name", () => {
    host({ revisions: [revision("b", 0, "ana", "publish"), revision("a", 90, "gone")] });
    const entries = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(entries).toEqual(["t0Ana Ruiz · Published", "t90Former member · Saved"]);
  });

  it("shows a session as one entry that expands, and keeps it open when a page joins it", async () => {
    const { user, showEntries } = host({ revisions: [revision("c", 0), revision("b", 10)] });
    const session = screen.getByRole("button", { name: /2 versions/ });
    expect(session.getAttribute("aria-expanded")).toBe("false");
    await user.click(session);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);

    showEntries([revision("c", 0), revision("b", 10), revision("a", 20)]);
    expect(screen.getByRole("button", { name: /3 versions/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: /^t20/ })).toBeDefined();
  });
});

describe("DocTimelinePanel selected version", () => {
  it("shows the version read-only and goes back without asking", async () => {
    const { user, calls } = host();
    await user.click(screen.getByRole("button", { name: /^t0/ }));
    expect(screen.getByText("text of a")).toBeDefined();
    await user.click(goBackButton()!);
    expect(calls.goBack).toHaveBeenCalledOnce();
  });

  it("offers a reader the text but no way to go back", async () => {
    const { user } = host({ canGoBack: false });
    await user.click(screen.getByRole("button", { name: /^t0/ }));
    expect(screen.getByText("text of a")).toBeDefined();
    expect(goBackButton()).toBeNull();
  });

  it("asks before replacing a draft that has unpublished changes", async () => {
    const { user, calls } = host({ confirmReplace: true });
    await user.click(screen.getByRole("button", { name: /^t0/ }));
    await user.click(goBackButton()!);
    expect(calls.goBack).not.toHaveBeenCalled();
    expect(screen.getByText(/Your draft has unpublished changes/)).toBeDefined();
    expect(document.activeElement?.textContent).toBe("Cancel");

    await user.keyboard("{Escape}");
    expect(screen.queryByText(/Your draft has unpublished changes/)).toBeNull();
    expect(screen.getByText("text of a")).toBeDefined();
    expect(document.activeElement).toBe(goBackButton());

    await user.click(goBackButton()!);
    await user.click(screen.getByRole("button", { name: "Replace my draft" }));
    expect(calls.goBack).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(goBackButton());

    await user.keyboard("{Escape}");
    expect(screen.queryByText("text of a")).toBeNull();
  });

  it("does not ask again while it is going back", async () => {
    const { user, calls } = host({ confirmReplace: true, goingBack: true });
    await user.click(screen.getByRole("button", { name: /^t0/ }));
    await user.click(screen.getByRole("button", { name: "Going back…" }));
    expect(screen.queryByText(/Your draft has unpublished changes/)).toBeNull();
    expect(calls.goBack).not.toHaveBeenCalled();
  });

  it("says why going back is blocked and does not do it", async () => {
    const { user, calls } = host({ blockedReason: "Publishing is in progress." });
    await user.click(screen.getByRole("button", { name: /^t0/ }));
    expect(screen.getByText("Publishing is in progress.")).toBeDefined();
    await user.click(goBackButton()!);
    expect(calls.goBack).not.toHaveBeenCalled();
  });

  it("says when the latest text is not saved", async () => {
    const { user } = host({ outcome: "blocked" });
    await user.click(screen.getByRole("button", { name: /^t0/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/latest text is not saved/);
  });
});

describe("DocTimelinePanel keyboard", () => {
  it("moves focus into the version and back to its entry, then closes", async () => {
    const { user, calls } = host({ revisions: [revision("b", 0), revision("a", 90)] });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close timeline");
    await user.tab();
    await user.tab();
    expect(document.activeElement?.getAttribute("data-revision")).toBe("a");
    await user.keyboard("{Enter}");
    expect(document.activeElement?.textContent).toBe("All versions");
    await user.keyboard("{Escape}");
    expect(calls.onClose).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute("data-revision")).toBe("a");
    await user.keyboard("{Escape}");
    expect(calls.onClose).toHaveBeenCalledOnce();
  });

  it("opens from the keyboard and gives focus back to what opened it", async () => {
    function Toggle() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Timeline
          </button>
          {open ? (
            <DocTimelinePanel
              canGoBack={false}
              memberNames={new Map()}
              formatTime={String}
              onClose={() => setOpen(false)}
              timeline={{
                status: "ready",
                revisions: [revision("b", 0), revision("a", 90)],
                hasMore: false,
                loadingMore: false,
                loadMore: () => {},
                retry: () => {},
                selected: null,
                select: () => {},
                retryVersion: () => {},
                goingBack: false,
                outcome: null,
                goBack: () => {},
              }}
            />
          ) : null}
        </>
      );
    }
    render(<Toggle />);
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/docs/doc-timeline-panel.tsx",
      trigger: () => screen.getByRole("button", { name: "Timeline" }),
      overlay: () => screen.queryByRole("complementary"),
    });
  });
});
