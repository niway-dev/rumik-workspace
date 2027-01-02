import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openProposal } from "@rumik/application/docs";
import {
  clearUnpublishedReview,
  consumeUnpublishedReview,
  queueUnpublishedReview,
} from "@rumik/sync-react";
import { ROWS, renderShell, row, seedStore } from "./harness";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const docBody = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];

const liveDocView = (id: string, title: string) => ({
  id,
  scopeKey: "ws",
  number: 1,
  key: "DOC-1",
  title,
  status: "published",
  tags: [] as string[],
  ownerMemberId: "m1",
  access: "write" as const,
  rev: 3,
});

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

beforeEach(() => {
  localStorage.clear();
  clearUnpublishedReview();
});

afterEach(() => {
  clearUnpublishedReview();
});

describe("Desktop unpublished reminder (badge, strip, Home and Docs handoff)", () => {
  it("shows Docs badge with spoken label, shows strip on Issues, keeps it on Home and hides for today", async () => {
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
    expect(within(strip).getByText(/Plan Q1/)).toBeInTheDocument();

    await user.click(screen.getByTestId("rail-home"));
    await screen.findByRole("heading", { name: /Good (morning|afternoon|evening)/ });
    expect(screen.getByRole("complementary", { name: "Unpublished changes" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Don't forget to publish" })).toBeNull();

    await user.click(screen.getByTestId("rail-issues"));
    const backStrip = await screen.findByRole("complementary", { name: "Unpublished changes" });
    await user.click(within(backStrip).getByRole("button", { name: "Hide for today" }));
    expect(screen.queryByRole("complementary", { name: "Unpublished changes" })).toBeNull();
    expect(screen.getByTestId("rail-docs-badge")).toHaveTextContent("1");
    expect(shell.tabs().active?.location.kind).toBe("team-issues");
  });

  it("drops a review whose doc never opened when moving between two areas without a doc", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: SCOPES, rows: ROWS });
    const shell = await renderShell({ landing: { teamId: "t1" }, store });
    await user.click(await screen.findByTestId("rail-issues"));
    queueUnpublishedReview({
      workspaceId: "w1",
      docId: "missing",
      origin: "offline",
      changesetId: null,
    });
    await user.click(screen.getByTestId("rail-inbox"));
    await waitFor(() => expect(shell.tabs().active?.location.kind).toBe("inbox"));
    expect(consumeUnpublishedReview("w1", "missing")).toBeNull();
  });

  it("publishes from the strip on Home cleanly and opens conflict review in DesktopDocsScreen without saving", async () => {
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

    const conflictDocView = liveDocView("d2", "Conflict doc");
    const emptyList: unknown[] = [];
    const shell = await renderShell({
      landing: "home",
      store,
      live: (ref, args) => {
        const name = getFunctionName(ref as never);
        if (name === "bodies:getBody") {
          return bodies[(args as { rootId?: string }).rootId ?? ""] ?? null;
        }
        if (name === "docs:getDoc") {
          const docId = (args as { docId?: string }).docId ?? "";
          return docId === "d2" ? conflictDocView : null;
        }
        if (name === "docGrants:listDocGrants") return emptyList;
        if (name === "teams:listTeams") return emptyList;
        return null;
      },
      mutation: async (ref) => {
        const name = getFunctionName(ref as never);
        if (name === "bodies:saveBody") return saveBody();
        if (name === "changesets:discardChangeset") return discardChangeset();
        return null;
      },
    });

    const strip = await screen.findByRole("complementary", { name: "Unpublished changes" });
    await user.click(within(strip).getByRole("button", { name: /Review/ }));
    const section = within(strip).getByRole("region", { name: /./ });
    const buttons = within(section).getAllByRole("button", { name: "Publish" });
    await user.click(buttons[0]!);
    await waitFor(() => expect(saveBody).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(discardChangeset).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(within(strip).queryByRole("region", { name: /./ })).not.toBeInTheDocument(),
    );

    saveBody.mockClear();
    discardChangeset.mockClear();
    await user.click(within(strip).getByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(shell.tabs().active?.location).toEqual({ kind: "docs", docId: "d2", tab: "editor" }),
    );
    expect(saveBody).not.toHaveBeenCalled();
    expect(discardChangeset).not.toHaveBeenCalled();
    expect(await screen.findByText(/My conflict/)).toBeInTheDocument();
    expect(screen.getByText(/Teammate/)).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent("My conflict edit");
    expect(screen.getByRole("main")).toHaveTextContent("Teammate edit");
  });

  it("opens DesktopDocsScreen merge view from Review handoff", async () => {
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
          baseRev: 3,
          createdAt: Date.now() - 60_000,
          patch: {
            contentJson: JSON.stringify(docBody("Desktop review body")),
            baseContentJson: JSON.stringify(docBody("Server body")),
          },
        }),
      ],
    });

    const serverBody = { rev: 3, content: docBody("Server body") };
    const planDocView = liveDocView("d1", "Plan Q1");
    const emptyList: unknown[] = [];
    await renderShell({
      landing: "home",
      store,
      live: (ref, args) => {
        const name = getFunctionName(ref as never);
        if (name === "bodies:getBody") return serverBody;
        if (name === "docs:getDoc") {
          const docId = (args as { docId?: string }).docId ?? "";
          return docId === "d1" ? planDocView : null;
        }
        if (name === "docGrants:listDocGrants") return emptyList;
        if (name === "teams:listTeams") return emptyList;
        return null;
      },
    });

    const strip = await screen.findByRole("complementary", { name: "Unpublished changes" });
    await user.click(within(strip).getByRole("button", { name: "Review" }));
    expect(await screen.findByText("Desktop review body")).toBeInTheDocument();
  });

  it("keeps a handed-off agent proposal conflict open in DesktopDocsScreen while proposals load", async () => {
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
        row("changesets", "cs-agent", "user:m1", {
          status: "open",
          source: "cli",
          name: "docs push: DOC-1",
          updatedAt: 500,
        }),
        row("changesetOps", "op-agent", "user:m1", {
          changesetId: "cs-agent",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: "ws",
          baseRev: 2,
          createdAt: 500,
          patch: {
            contentJson: JSON.stringify(docBody("Desktop agent proposal")),
            baseContentJson: JSON.stringify(docBody("Base body")),
          },
        }),
      ],
    });

    const conflict = await openProposal(
      { loadBody: async () => ({ rev: 3, content: docBody("Teammate desktop body") }) },
      {
        docId: "d1",
        scopeKey: "ws",
        baseRev: 2,
        baseContent: docBody("Base body"),
        content: docBody("Desktop agent proposal"),
      },
    );

    let releaseProposals: (() => void) | null = null;
    const realListRows = store.listRows.bind(store);
    vi.spyOn(store, "listRows").mockImplementation(async (table, filter) => {
      if (table === "changesets" && releaseProposals === null) {
        await new Promise<void>((resolve) => {
          releaseProposals = resolve;
        });
      }
      return realListRows(table, filter);
    });

    queueUnpublishedReview({
      workspaceId: "w1",
      docId: "d1",
      origin: "agent",
      changesetId: "cs-agent",
      draft: {
        changesetId: "cs-agent",
        opId: "op-agent",
        name: "docs push: DOC-1",
        source: "cli",
        docId: "d1",
        scopeKey: "ws",
        baseRev: 2,
        content: docBody("Desktop agent proposal"),
        baseContent: docBody("Base body"),
        metaKeys: [],
        savedAt: 500,
        updatedAt: 500,
      },
      conflict,
    });

    const teammateBody = { rev: 3, content: docBody("Teammate desktop body") };
    const planDocView = liveDocView("d1", "Plan Q1");
    const emptyList: unknown[] = [];
    await renderShell({
      landing: { location: { kind: "docs", docId: "d1", tab: "editor" } },
      store,
      live: (ref) => {
        const name = getFunctionName(ref as never);
        if (name === "bodies:getBody") return teammateBody;
        if (name === "docs:getDoc") return planDocView;
        if (name === "docGrants:listDocGrants") return emptyList;
        if (name === "teams:listTeams") return emptyList;
        return null;
      },
    });

    expect(await screen.findByText(/Desktop agent proposal/)).toBeInTheDocument();
    expect(screen.getByText(/Teammate desktop body/)).toBeInTheDocument();

    await waitFor(() => expect(releaseProposals).not.toBeNull());
    await act(async () => {
      releaseProposals!();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(screen.getByText(/Desktop agent proposal/)).toBeInTheDocument();
  });
});
