import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  draftEntry,
  publishedEntry,
  type DocTimelineDraftVersion,
  type DocTimelineEntry,
  type DocTimelineRevision,
} from "@rumik/domain/docs";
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

const published = (...args: Parameters<typeof revision>) => publishedEntry(revision(...args));

const draft = (
  id: string,
  minutesAgo: number,
  rest: Partial<DocTimelineDraftVersion> = {},
): DocTimelineEntry =>
  draftEntry({ id, kind: "checkpoint", savedAt: 1_000_000_000 - minutesAgo * MINUTE, ...rest });

const content = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

type Options = Partial<Omit<DocTimelinePanelProps, "timeline">> & {
  status?: DocTimelinePanelProps["timeline"]["status"];
  entries?: DocTimelineEntry[];
  draftsFailed?: boolean;
  hasMore?: boolean;
  outcome?: DocTimelinePanelProps["timeline"]["outcome"];
  goingBack?: boolean;
};

/** The panel with the selection a real timeline would hold. */
function host(options: Options = {}) {
  const calls = { loadMore: vi.fn(), retry: vi.fn(), goBack: vi.fn(), onClose: vi.fn() };
  const { status = "ready", entries: initial = [published("a", 0)] } = options;
  type Shown = {
    entries: DocTimelineEntry[];
    hasMore: boolean;
    versionStatus: "ready" | "expired";
  };
  function Host({ entries, hasMore, versionStatus }: Shown) {
    const [picked, setPicked] = useState<DocTimelineEntry | null>(null);
    return (
      <DocTimelinePanel
        canGoBack
        memberNames={new Map([["ana", "Ana Ruiz"]])}
        formatTime={(at) => `t${(1_000_000_000 - at) / MINUTE}`}
        formatDay={(at) => `day ${at}`}
        onClose={calls.onClose}
        {...options}
        timeline={{
          status,
          entries,
          draftsFailed: options.draftsFailed ?? false,
          hasMore,
          loadingMore: false,
          loadMore: calls.loadMore,
          retry: calls.retry,
          selected:
            picked === null
              ? null
              : versionStatus === "expired"
                ? { entry: picked, status: "expired" }
                : { entry: picked, status: "ready", content: content(`text of ${picked.id}`) },
          select: setPicked,
          retryVersion: () => {},
          goingBack: options.goingBack ?? false,
          outcome: options.outcome ?? null,
          goBack: calls.goBack,
        }}
      />
    );
  }
  let current: Shown = {
    entries: initial,
    hasMore: options.hasMore ?? false,
    versionStatus: "ready",
  };
  const view = render(<Host {...current} />);
  return {
    calls,
    user: userEvent.setup(),
    show: (next: Partial<Shown>) => {
      current = { ...current, ...next };
      view.rerender(<Host {...current} />);
    },
  };
}

const goBackButton = () => screen.queryByRole("button", { name: "Go back to this version" });
const rows = () => screen.getAllByRole("listitem").map((item) => item.textContent);

describe("DocTimelinePanel states", () => {
  it("says it is loading", () => {
    host({ status: "loading", entries: [] });
    expect(screen.getByRole("status").textContent).toBe("Loading the timeline…");
  });

  it("says there is nothing yet", () => {
    host({ entries: [] });
    expect(screen.getByText("No versions yet.")).toBeDefined();
  });

  it("does not say there is nothing while older pages remain", () => {
    host({ entries: [], hasMore: true });
    expect(screen.queryByText("No versions yet.")).toBeNull();
    expect(screen.getByRole("button", { name: "Load more" })).toBeDefined();
  });

  it("keeps the published versions when the drafts cannot load, and offers to try again", async () => {
    const { user, calls } = host({ draftsFailed: true });
    expect(screen.getByRole("alert").textContent).toContain("Your draft versions could not load.");
    expect(screen.getByRole("button", { name: /^t0/ })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(calls.retry).toHaveBeenCalledOnce();
  });

  it("says it needs a connection and lists nothing", () => {
    host({ status: "offline" });
    expect(screen.getByRole("status").textContent).toBe("The timeline needs a connection.");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("says it could not load and offers to try again", async () => {
    const { user, calls } = host({ status: "error", entries: [] });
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
    host({ entries: [published("b", 0, "ana", "publish"), published("a", 90, "gone")] });
    expect(rows()).toEqual(["t0Ana Ruiz · Published", "t90Former member · Saved"]);
  });

  it("labels a member whose display name is blank", () => {
    host({
      entries: [published("a", 0, "blank")],
      memberNames: new Map([["blank", "   "]]),
    });
    expect(rows()).toEqual(["t0Unnamed member · Saved"]);
  });

  it("marks draft versions as the member's alone, with the day a closed draft expires", () => {
    host({
      entries: [
        draft("d2", 0),
        draft("d1", 90, { kind: "discarded", expiresAt: 7 }),
        published("a", 180),
      ],
    });
    expect(rows()).toEqual([
      "t0Only youDraft version",
      "t90Only youClosed draft · Expires day 7",
      "t180Ana Ruiz · Saved",
    ]);
  });

  it("shows a session as one entry that expands, and keeps it open when a page joins it", async () => {
    const { user, show } = host({ entries: [published("c", 0), published("b", 10)] });
    const session = screen.getByRole("button", { name: /2 versions/ });
    expect(session.getAttribute("aria-expanded")).toBe("false");
    await user.click(session);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);

    show({ entries: [published("c", 0), published("b", 10), published("a", 20)] });
    expect(screen.getByRole("button", { name: /3 versions/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: /^t20/ })).toBeDefined();
  });

  it("never puts a draft version in a session", () => {
    host({ entries: [published("c", 0), draft("d", 5), published("b", 10)] });
    expect(screen.queryByRole("button", { name: /versions/ })).toBeNull();
    expect(rows()).toEqual([
      "t0Ana Ruiz · Saved",
      "t5Only youDraft version",
      "t10Ana Ruiz · Saved",
    ]);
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

  it("asks before the member's own draft text reaches every reader", async () => {
    const { user, calls } = host({ editsAreShared: true, entries: [draft("d", 0)] });
    await user.click(screen.getByRole("button", { name: /^t0/ }));
    await user.click(goBackButton()!);
    expect(calls.goBack).not.toHaveBeenCalled();
    expect(screen.getByText(/everyone who can read it will see/)).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Show it to everyone" }));
    expect(calls.goBack).toHaveBeenCalledOnce();
  });

  it("drops the question about the draft when the document becomes live under it", async () => {
    const select = vi.fn();
    const goBack = vi.fn();
    const panel = (live: boolean) => (
      <DocTimelinePanel
        canGoBack
        confirmReplace={!live}
        editsAreShared={live}
        memberNames={new Map()}
        formatTime={String}
        formatDay={String}
        onClose={() => {}}
        timeline={{
          status: "ready",
          entries: [draft("d", 0)],
          draftsFailed: false,
          hasMore: false,
          loadingMore: false,
          loadMore: () => {},
          retry: () => {},
          selected: { entry: draft("d", 0), status: "ready", content: content("mine") },
          select,
          retryVersion: () => {},
          goingBack: false,
          outcome: null,
          goBack,
        }}
      />
    );
    const view = render(panel(false));
    await userEvent.click(goBackButton()!);
    expect(screen.getByRole("button", { name: "Replace my draft" })).toBeDefined();
    view.rerender(panel(true));
    expect(screen.queryByRole("button", { name: "Show it to everyone" })).toBeNull();
    expect(goBackButton()).not.toBeNull();
    expect(goBack).not.toHaveBeenCalled();
  });

  it("does not ask for a published version, which the readers saw already", async () => {
    const { user, calls } = host({ editsAreShared: true });
    await user.click(screen.getByRole("button", { name: /^t0/ }));
    await user.click(goBackButton()!);
    expect(calls.goBack).toHaveBeenCalledOnce();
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

  it("shows a draft version as private and goes back to it like any other", async () => {
    const { user, calls } = host({ entries: [draft("d", 5, { expiresAt: 7 })] });
    await user.click(screen.getByRole("button", { name: /^t5/ }));
    expect(screen.getByText("t5 · Draft version · Only you · Expires day 7")).toBeDefined();
    expect(screen.getByText("text of d")).toBeDefined();
    await user.click(goBackButton()!);
    expect(calls.goBack).toHaveBeenCalledOnce();
  });

  it("says a draft expired and offers neither its text nor going back", async () => {
    const { user, show } = host({
      entries: [draft("d", 5, { kind: "discarded", expiresAt: 7 })],
    });
    await user.click(screen.getByRole("button", { name: /^t5/ }));
    show({ versionStatus: "expired", entries: [] });
    expect(screen.getByRole("alert").textContent).toBe(
      "This draft expired on day 7 and can no longer be opened.",
    );
    expect(screen.queryByText("text of d")).toBeNull();
    expect(goBackButton()).toBeNull();
    await user.click(screen.getByRole("button", { name: "All versions" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not let a question the expiry removed swallow Escape", async () => {
    const { user, calls, show } = host({
      confirmReplace: true,
      entries: [draft("d", 5, { expiresAt: 7 })],
    });
    await user.click(screen.getByRole("button", { name: /^t5/ }));
    await user.click(goBackButton()!);
    show({ versionStatus: "expired" });
    // The question held the focus; the panel takes it.
    expect(document.activeElement).toBe(screen.getByRole("complementary"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.onClose).not.toHaveBeenCalled();
  });
});

describe("DocTimelinePanel keyboard", () => {
  it("moves focus into the version and back to its entry, then closes", async () => {
    const { user, calls } = host({ entries: [published("b", 0), published("a", 90)] });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close timeline");
    await user.tab();
    await user.tab();
    expect(document.activeElement?.getAttribute("data-entry")).toBe("a");
    await user.keyboard("{Enter}");
    expect(document.activeElement?.textContent).toBe("All versions");
    await user.keyboard("{Escape}");
    expect(calls.onClose).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute("data-entry")).toBe("a");
    await user.keyboard("{Escape}");
    expect(calls.onClose).toHaveBeenCalledOnce();
  });

  it("keeps the focus in the panel when the focused entry expires off the list", async () => {
    const { user, calls, show } = host({
      entries: [published("b", 0), draft("d", 90, { expiresAt: 7 })],
    });
    await user.tab();
    await user.tab();
    expect(document.activeElement?.getAttribute("data-entry")).toBe("d");
    show({ entries: [published("b", 0)] });
    expect(document.activeElement).toBe(screen.getByRole("complementary"));
    await user.keyboard("{Escape}");
    expect(calls.onClose).toHaveBeenCalledOnce();
  });

  it("keeps the focus in the panel when the last page removes Load more", async () => {
    const { user, show } = host({ hasMore: true });
    await user.click(screen.getByRole("button", { name: "Load more" }));
    show({ hasMore: false });
    expect(document.activeElement).toBe(screen.getByRole("complementary"));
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
              formatDay={String}
              onClose={() => setOpen(false)}
              timeline={{
                status: "ready",
                entries: [published("b", 0), draft("d", 90)],
                draftsFailed: false,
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
