import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useCommandHandler, useCommandRegistry, type CommandRegistry } from "@rumik/web-ui";
import { ROWS, renderShell, seedStore } from "./harness";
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
  registerCommand = false,
}: {
  initialPeek?: IssuePeekRequest | null;
  initialNewIssue?: IssueNewIssueRequest | null;
  onCreated?: (issueId: string, asDraft: boolean) => void;
  onOpenFull?: (target: { teamId: string; issueId: string }) => void;
  registerCommand?: boolean;
}) {
  const [peek, setPeek] = useState<IssuePeekRequest | null>(initialPeek);
  const [newIssue, setNewIssue] = useState<IssueNewIssueRequest | null>(initialNewIssue);
  useCommandHandler("new-issue", () => setNewIssue({ teamId: "t1" }), registerCommand);
  return (
    <div>
      <button type="button" data-row="i1" onClick={() => setPeek({ teamId: "t1", issueId: "i1" })}>
        Open issue
      </button>
      <button type="button" onClick={() => setNewIssue((value) => value ?? { teamId: "t1" })}>
        Open form
      </button>
      <IssueOverlays
        peek={peek}
        newIssue={newIssue}
        onClose={() => {
          setPeek(null);
          setNewIssue(null);
        }}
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
    // t2 is not warm in this access state: the overlay says so instead of guessing.
    expect(await screen.findByText("Not available here")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open in team" }));
    expect(onOpenFull).toHaveBeenCalledWith({ teamId: "t2", issueId: "i5" });
  });
});
