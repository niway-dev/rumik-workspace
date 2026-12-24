import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeUnpublishedReview } from "@rumik/sync-react";
import { ROWS, renderShell, row, seedStore } from "./harness";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const docBody = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

beforeEach(() => {
  localStorage.clear();
});

describe("Desktop unpublished reminder (badge, strip and Home)", () => {
  it("shows Docs badge with spoken label, shows strip on Issues, hides on Home and hides for today", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("docs", "d1", "ws", {
          number: 1,
          title: "Plan Q1",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("changesets", "cs1", "user:m1", {
          status: "open",
          source: "file",
          name: "DOC-1 Plan Q1",
          updatedAt: Date.now() - 60_000,
        }),
        row("changesetOps", "op1", "user:m1", {
          changesetId: "cs1",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: Date.now() - 60_000,
          patch: {
            contentJson: JSON.stringify(docBody("Mine")),
            baseContentJson: JSON.stringify(docBody("Base")),
          },
        }),
      ],
    });

    const shell = await renderShell({ landing: { teamId: "t1" }, store });

    expect(await screen.findByTestId("rail-docs-badge")).toHaveTextContent("1");
    expect(screen.getByTestId("rail-docs")).toHaveAttribute(
      "aria-label",
      "Docs (1 document with unpublished changes)",
    );
    const strip = await screen.findByRole("complementary", { name: "Unpublished changes" });
    expect(within(strip).getByRole("status")).toHaveTextContent(/Plan Q1/);

    // Navigate to Home: strip hides, Home section shows.
    await user.click(screen.getByTestId("rail-home"));
    expect(
      await screen.findByRole("region", { name: "Don't forget to publish" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Unpublished changes" })).toBeNull();

    // Back to Issues: Hide for today hides strip, badge stays.
    await user.click(screen.getByTestId("rail-issues"));
    const backStrip = await screen.findByRole("complementary", { name: "Unpublished changes" });
    await user.click(within(backStrip).getByRole("button", { name: "Hide for today" }));
    expect(screen.queryByRole("complementary", { name: "Unpublished changes" })).toBeNull();
    expect(screen.getByTestId("rail-docs-badge")).toHaveTextContent("1");
    expect(shell.tabs().active?.location.kind).toBe("team-issues");
  });

  it("publishes from Home cleanly and opens conflict review without saving", async () => {
    const user = userEvent.setup();
    const bodies: Record<string, { rev: number; content: unknown }> = {
      d1: { rev: 1, content: docBody("Base") },
      d2: { rev: 2, content: docBody("Teammate edit") },
    };
    const saveBody = vi.fn(async () => ({ rev: 2 }));
    const discardChangeset = vi.fn(async () => null);
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("docs", "d1", "ws", {
          number: 1,
          title: "Clean doc",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d2", "ws", {
          number: 2,
          title: "Conflict doc",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("changesets", "cs1", "user:m1", {
          status: "open",
          source: "file",
          name: "DOC-1 Clean doc",
          updatedAt: Date.now() - 60_000,
        }),
        row("changesetOps", "op1", "user:m1", {
          changesetId: "cs1",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: Date.now() - 60_000,
          patch: {
            contentJson: JSON.stringify(docBody("My clean edit")),
            baseContentJson: JSON.stringify(docBody("Base")),
          },
        }),
        row("changesets", "cs2", "user:m1", {
          status: "open",
          source: "file",
          name: "DOC-2 Conflict doc",
          updatedAt: Date.now() - 120_000,
        }),
        row("changesetOps", "op2", "user:m1", {
          changesetId: "cs2",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d2",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: Date.now() - 120_000,
          patch: {
            contentJson: JSON.stringify(docBody("My conflict edit")),
            baseContentJson: JSON.stringify(docBody("Base")),
          },
        }),
      ],
    });

    const shell = await renderShell({
      landing: "home",
      store,
      live: (ref, args) => {
        const name = getFunctionName(ref as never);
        if (name === "bodies:getBody") {
          return bodies[(args as { rootId?: string }).rootId ?? ""] ?? null;
        }
        return null;
      },
      mutation: async (ref) => {
        const name = getFunctionName(ref as never);
        if (name === "bodies:saveBody") return saveBody();
        if (name === "changesets:discardChangeset") return discardChangeset();
        return null;
      },
    });

    const section = await screen.findByRole("region", { name: "Don't forget to publish" });
    const buttons = within(section).getAllByRole("button", { name: "Publish" });
    await user.click(buttons[0]!);
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(discardChangeset).toHaveBeenCalledTimes(1));

    saveBody.mockClear();
    discardChangeset.mockClear();
    await user.click(within(section).getByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(shell.tabs().active?.location).toEqual({ kind: "docs", docId: "d2", tab: "editor" }),
    );
    expect(saveBody).not.toHaveBeenCalled();
    expect(discardChangeset).not.toHaveBeenCalled();
    // Clean up any queued handoff if DesktopDocsScreen did not mount live doc yet.
    act(() => {
      consumeUnpublishedReview("d2");
    });
  });
});
