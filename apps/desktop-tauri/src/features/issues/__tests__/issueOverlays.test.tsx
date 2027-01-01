import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useCommandHandler, useCommandRegistry, type CommandRegistry } from "@rumik/web-ui";
import { ROWS, headerNewIssueButton, renderShell, row, seedStore } from "./harness";
import { IssueOverlays, type IssueNewIssueRequest, type IssuePeekRequest } from "../issue-overlays";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";
const seed = () => seedStore({ scopes: ["ws", "team:t1", "team:t2", USER_SCOPE], rows: ROWS });

type WriteCall = { fn: string; args: Record<string, unknown> };
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

function OverlayPage({
  initialPeek = null,
  initialNewIssue = null,
  onCreated,
  onOpenFull,
  onPeekControl,
  registerCommand = false,
}: {
  initialPeek?: IssuePeekRequest | null;
  initialNewIssue?: IssueNewIssueRequest | null;
  onCreated?: (issueId: string, asDraft: boolean) => void;
  onOpenFull?: (target: { teamId: string; issueId: string }) => void;
  onPeekControl?: (setPeek: (peek: IssuePeekRequest | null) => void) => void;
  registerCommand?: boolean;
}) {
  const [peek, setPeek] = useState<IssuePeekRequest | null>(initialPeek);
  const [newIssue, setNewIssue] = useState<IssueNewIssueRequest | null>(initialNewIssue);
  onPeekControl?.(setPeek);
  useCommandHandler("new-issue", () => setNewIssue({ teamId: "t1" }), registerCommand);
  return (
    <div>
      <button type="button" data-row="i1" onClick={() => setPeek({ teamId: "t1", issueId: "i1" })}>
        Open issue
      </button>
      <button type="button" data-row="i2" onClick={() => setPeek({ teamId: "t1", issueId: "i2" })}>
        Switch issue
      </button>
      <button type="button" onClick={() => setNewIssue((value) => value ?? { teamId: "t1" })}>
        Open form
      </button>
      <IssueOverlays
        peek={peek}
        newIssue={newIssue}
        onClosePeek={() => setPeek(null)}
        onCloseNewIssue={() => setNewIssue(null)}
        onCreated={onCreated}
        onOpenFull={onOpenFull}
        returnFocusTo={() => document.querySelector<HTMLElement>('[data-row="i1"]')}
      />
    </div>
  );
}

let capturedRegistry: CommandRegistry | null = null;

function RequestButton() {
  const registry = useCommandRegistry();
  capturedRegistry = registry;
  return <span data-testid="registry-capture" />;
}

describe("IssueOverlays (desktop)", () => {
  it("shows, edits, closes and returns focus outside a team screen", async () => {
    const user = userEvent.setup();
    const onOpenFull = vi.fn();
    const { engine } = await renderShell({
      store: await seed(),
      ui: <OverlayPage initialPeek={{ teamId: "t1", issueId: "i1" }} onOpenFull={onOpenFull} />,
    });

    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByRole("textbox", { name: "Title" })).toHaveValue("Fix login redirect");
    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "Urgent" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { priority: 1 } },
    });

    await user.click(within(peek).getByRole("button", { name: "Open in full" }));
    expect(onOpenFull).toHaveBeenCalledWith({ teamId: "t1", issueId: "i1" });

    within(peek).getByRole("button", { name: "Close peek" }).focus();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(document.querySelector('[data-row="i1"]')).toHaveFocus();
  });

  it("closes the peek or the form in a shared team without dismissing the other", async () => {
    const user = userEvent.setup();
    await renderShell({
      store: await seed(),
      ui: (
        <OverlayPage
          initialPeek={{ teamId: "t1", issueId: "i1" }}
          initialNewIssue={{ teamId: "t1" }}
        />
      ),
    });
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open form" }));
    const reopened = await screen.findByRole("dialog", { name: /New issue/ });
    await user.type(within(reopened).getByLabelText("Title"), "Kept draft");
    const peek = screen.getByRole("complementary", { name: "Issue peek", hidden: true });
    await user.click(within(peek).getByRole("button", { name: "Close peek", hidden: true }));
    await waitFor(() =>
      expect(
        screen.queryByRole("complementary", { name: "Issue peek", hidden: true }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("dialog", { name: /New issue/ })).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog", { name: /New issue/ })).getByLabelText("Title"),
    ).toHaveValue("Kept draft");
  });

  it("opens the New issue form outside a team screen assigned to the member", async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    const { engine } = await renderShell({
      store: await seed(),
      ui: <OverlayPage initialNewIssue={{ teamId: "t1" }} onCreated={onCreated} />,
    });

    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: Ada Lovelace" })).toBeVisible();
    await user.type(within(dialog).getByLabelText("Title"), "From the overlay");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:createIssue",
      args: {
        teamId: "t1",
        title: "From the overlay",
        assigneeMemberId: "m1",
      },
    });
    expect(onCreated).toHaveBeenCalledWith(expect.any(String), false);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens one dialog per request", async () => {
    capturedRegistry = null;
    await renderShell({
      store: await seed(),
      ui: (
        <>
          <RequestButton />
          <OverlayPage registerCommand />
        </>
      ),
    });
    await waitFor(() => expect(capturedRegistry).not.toBeNull());
    act(() => {
      expect(capturedRegistry!.request("new-issue")).toBe(true);
    });
    expect(await screen.findAllByRole("dialog", { name: /New issue/ })).toHaveLength(1);
    act(() => {
      expect(capturedRegistry!.request("new-issue")).toBe(true);
    });
    expect(screen.getAllByRole("dialog", { name: /New issue/ })).toHaveLength(1);
  });

  it("does not register the new-issue command itself", async () => {
    capturedRegistry = null;
    await renderShell({
      store: await seed(),
      ui: (
        <>
          <RequestButton />
          <OverlayPage initialNewIssue={{ teamId: "t1" }} />
        </>
      ),
    });
    await waitFor(() => expect(capturedRegistry).not.toBeNull());
    let result = true;
    act(() => {
      result = capturedRegistry!.request("new-issue");
    });
    expect(result).toBe(false);
    expect(screen.getAllByRole("dialog", { name: /New issue/ })).toHaveLength(1);
  });

  it("starts C and the New issue button assigned to the member, while a column + keeps its defaults", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
      rows: ROWS,
    });
    await renderShell({ store });
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.click(document.body);
    await user.keyboard("c");
    let dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: Ada Lovelace" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(headerNewIssueButton());
    dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: Ada Lovelace" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.keyboard("b");
    await user.click(await screen.findByRole("button", { name: "Add issue to Done" }));
    dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: No assignee" })).toBeVisible();
  });

  it("reports a team outside the replica as not available here and opens the team route", async () => {
    const user = userEvent.setup();
    const onOpenFull = vi.fn();
    const store = await seedStore({ scopes: ["ws", "team:t1"], rows: ROWS });
    await renderShell({
      store,
      ui: <OverlayPage initialPeek={{ teamId: "t2", issueId: "i5" }} onOpenFull={onOpenFull} />,
    });
    expect(await screen.findByText("Not available here")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open in team" }));
    expect(onOpenFull).toHaveBeenCalledWith({ teamId: "t2", issueId: "i5" });
  });

  it("uses the Spanish catalog for the unavailable states", async () => {
    const store = await seedStore({ scopes: ["ws"], rows: ROWS });
    await renderShell({
      locale: "es",
      store,
      ui: <OverlayPage initialPeek={{ teamId: "t2", issueId: "i5" }} />,
    });
    expect(await screen.findByText("No está disponible aquí")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cerrar" })).toBeInTheDocument();
  });

  it("clears the copy notice when the peeked issue changes", async () => {
    const user = userEvent.setup();
    await renderShell({
      store: await seed(),
      ui: <OverlayPage initialPeek={{ teamId: "t1", issueId: "i1" }} />,
    });
    await screen.findByRole("complementary", { name: "Issue peek" });
    fireEvent.keyDown(window, { key: ">", code: "Period", shiftKey: true, ctrlKey: true });
    expect(await screen.findByText(/^Copied /)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Switch issue" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("complementary", { name: "Issue peek" })).getByRole("textbox", {
          name: "Title",
        }),
      ).toHaveValue("Write the docs"),
    );
    expect(screen.queryByText(/^Copied /)).not.toBeInTheDocument();
  });

  it("returns focus after switching to another issue inside the peek", async () => {
    const user = userEvent.setup();
    let switchPeek: ((peek: IssuePeekRequest | null) => void) | null = null;
    await renderShell({
      store: await seed(),
      ui: (
        <OverlayPage
          initialPeek={{ teamId: "t1", issueId: "i1" }}
          onPeekControl={(setter) => {
            switchPeek = setter;
          }}
        />
      ),
    });
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    within(peek).getByRole("button", { name: "Close peek" }).focus();
    act(() => switchPeek!({ teamId: "t1", issueId: "i2" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("complementary", { name: "Issue peek" })).getByRole("textbox", {
          name: "Title",
        }),
      ).toHaveValue("Write the docs"),
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(document.querySelector('[data-row="i1"]')).toHaveFocus();
  });

  it("opens a New issue form for another team while a peek is open", async () => {
    await renderShell({
      store: await seed(),
      ui: (
        <OverlayPage
          initialPeek={{ teamId: "t1", issueId: "i1" }}
          initialNewIssue={{ teamId: "t2" }}
        />
      ),
    });
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeInTheDocument();
  });

  it("opens a sub-issue in the overlay peek without a full-page route", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
      rows: [
        ...ROWS,
        row("issues", "i6", "team:t1", {
          teamId: "t1",
          title: "Child issue",
          number: 11,
          statusId: "s-todo",
          priority: 0,
          labelIds: [],
          parentIssueId: "i1",
          sortKey: "a9",
        }),
      ],
    });
    await renderShell({
      store,
      ui: <OverlayPage initialPeek={{ teamId: "t1", issueId: "i1" }} />,
    });
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await user.click(within(peek).getByRole("button", { name: /Child issue/ }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("complementary", { name: "Issue peek" })).getByRole("textbox", {
          name: "Title",
        }),
      ).toHaveValue("Child issue"),
    );
  });

  it("keeps an unsaved description when the team stops being warm", async () => {
    const user = userEvent.setup();
    const store = await seed();
    const { refresh } = await renderShell({
      store,
      body: {
        rev: 3,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Steps" }] }],
        },
      },
      ui: <OverlayPage initialPeek={{ teamId: "t1", issueId: "i1" }} />,
    });
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const editor = await within(peek).findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard("Unsaved draft");
    await store.setAccessState({
      accessVersion: 2,
      scopes: ["ws", "team:t2", USER_SCOPE],
    });
    await refresh();
    expect(await screen.findByText(/no longer available/i)).toBeInTheDocument();
    expect(screen.getByText((content) => content.includes("Unsaved draft"))).toBeInTheDocument();
  });

  it("closes an unavailable New issue form that has no peek", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: ["ws", "team:t1"], rows: ROWS });
    await renderShell({ store, ui: <OverlayPage initialNewIssue={{ teamId: "t2" }} /> });
    await screen.findByText("Not available here");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Not available here")).not.toBeInTheDocument();
  });
});
