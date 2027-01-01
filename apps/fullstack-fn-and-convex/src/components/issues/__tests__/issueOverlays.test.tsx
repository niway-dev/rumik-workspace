import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, messages } from "@rumik/i18n";
import { TranslatedUiCopy } from "@rumik/i18n/ui";
import {
  CommandRegistryProvider,
  useCommandHandler,
  useCommandRegistry,
  type CommandRegistry,
} from "@rumik/web-ui";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_ID, TEAM_SCOPE, issueRow, renderInSync, row, seedWarmTeam } from "./replicaFixtures";

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  action: vi.fn(),
  release: vi.fn(async () => ({ released: true })),
  success: vi.fn(),
  error: vi.fn(),
  queries: [] as unknown[][],
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    mocks.queries.push(options.queryKey);
    const name = getFunctionName(options.queryKey[1] as never);
    const skipped = options.queryKey[2] === "skip";
    return {
      data:
        !skipped && name === "workspaces:getWorkspace"
          ? { me: { memberId: "m1" }, branchNameTemplate: null }
          : undefined,
      error: null,
      isFetching: false,
      refetch: async () => ({ data: undefined, isError: false }),
    };
  },
}));
vi.mock("convex/react", () => {
  const client = {
    connectionState: () => ({ isWebSocketConnected: true }),
    mutation: vi.fn(async () => ({})),
    action: mocks.action,
  };
  return {
    useConvex: () => client,
    useMutation: (ref: unknown) => {
      const name = getFunctionName(ref as never);
      if (name === "attachments:generateUploadUrl") return mocks.generate;
      if (name === "issues:releaseLease") return mocks.release;
      return vi.fn(async () => ({}));
    },
  };
});
vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error, message: mocks.success },
}));

import { TeamIssues } from "../team-issues";
import { IssueOverlays, type IssueNewIssueRequest, type IssuePeekRequest } from "../issue-overlays";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.queries.length = 0;
});

async function seed(extra: ReturnType<typeof row>[] = [], userScope = true) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(
    store,
    [issueRow("i1", 1, { title: "Issue i1", sortKey: "a0" })],
    userScope ? "user:m1" : undefined,
  );
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", {
        name: "Core",
        key: "CORE",
        defaultStatusId: "s1",
      }),
      row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active" }),
      ...extra,
    ],
    deletes: [],
  });
  return store;
}

type WriteCall = { fn: string; args: Record<string, unknown> };
const writes = (engine: { write: { mock: { calls: unknown[][] } } }) =>
  engine.write.mock.calls.map(([call]) => call as WriteCall);

function OverlayPage({
  initialPeek = null,
  initialNewIssue = null,
  registerCommand = false,
  draftMode,
  onCreated,
  onOpenFull,
  onPeekControl,
}: {
  initialPeek?: IssuePeekRequest | null;
  initialNewIssue?: IssueNewIssueRequest | null;
  registerCommand?: boolean;
  draftMode?: boolean;
  onCreated?: (issueId: string, asDraft: boolean) => void;
  onOpenFull?: (target: { teamId: string; issueId: string }) => void;
  onPeekControl?: (setPeek: (peek: IssuePeekRequest | null) => void) => void;
}) {
  const [peek, setPeek] = useState<IssuePeekRequest | null>(initialPeek);
  const [newIssue, setNewIssue] = useState<IssueNewIssueRequest | null>(initialNewIssue);
  onPeekControl?.(setPeek);
  useCommandHandler("new-issue", () => setNewIssue({ teamId: TEAM_ID }), registerCommand);
  return (
    <div>
      <button
        type="button"
        data-row="i1"
        onClick={() => setPeek({ teamId: TEAM_ID, issueId: "i1" })}
      >
        Open issue
      </button>
      <button
        type="button"
        data-row="i2"
        onClick={() => setPeek({ teamId: TEAM_ID, issueId: "i2" })}
      >
        Switch issue
      </button>
      <button type="button" onClick={() => setNewIssue((value) => value ?? { teamId: TEAM_ID })}>
        Open form
      </button>
      <IssueOverlays
        peek={peek}
        newIssue={newIssue}
        draftMode={draftMode}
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

describe("IssueOverlays (web)", () => {
  it("shows, edits, closes and returns focus outside a team screen", async () => {
    const user = userEvent.setup();
    const onOpenFull = vi.fn();
    const { engine } = renderInSync(
      <OverlayPage initialPeek={{ teamId: TEAM_ID, issueId: "i1" }} onOpenFull={onOpenFull} />,
      await seed(),
    );

    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByRole("textbox", { name: "Title" })).toHaveValue("Issue i1");
    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { workspaceId: "w1", issueId: "i1", patch: { priority: 2 } },
    });

    await user.click(within(peek).getByRole("button", { name: "Open in full" }));
    expect(onOpenFull).toHaveBeenCalledWith({ teamId: TEAM_ID, issueId: "i1" });

    const close = within(peek).getByRole("button", { name: "Close peek" });
    close.focus();
    await user.click(close);
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(document.querySelector('[data-row="i1"]')).toHaveFocus();
  });

  it("closes the peek or the form in a shared team without dismissing the other", async () => {
    const user = userEvent.setup();
    renderInSync(
      <OverlayPage
        initialPeek={{ teamId: TEAM_ID, issueId: "i1" }}
        initialNewIssue={{ teamId: TEAM_ID }}
      />,
      await seed(),
    );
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
    const { engine } = renderInSync(
      <OverlayPage initialNewIssue={{ teamId: TEAM_ID }} onCreated={onCreated} />,
      await seed(),
    );

    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: Ada Lovelace" })).toBeVisible();
    await user.type(within(dialog).getByLabelText("Title"), "From the overlay");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:createIssue",
      args: {
        workspaceId: "w1",
        teamId: TEAM_ID,
        title: "From the overlay",
        assigneeMemberId: "m1",
      },
    });
    expect(onCreated).toHaveBeenCalledWith(expect.any(String), false);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows staged draft values and sends edits to the draft in draft mode", async () => {
    const user = userEvent.setup();
    const store = await seed([
      row("changesets", "c1", "user:m1", {
        status: "open",
        name: "Draft",
        ownerMemberId: "m1",
        opCount: 1,
        updatedAt: 10,
      }),
      row("changesetOps", "o1", "user:m1", {
        changesetId: "c1",
        seq: 1,
        targetKind: "issue",
        opType: "update",
        targetId: "i1",
        targetScopeKey: TEAM_SCOPE,
        baseRev: 1,
        patch: { title: "Staged title", priority: 0 },
      }),
    ]);
    const { engine } = renderInSync(
      <OverlayPage initialPeek={{ teamId: TEAM_ID, issueId: "i1" }} draftMode />,
      store,
    );
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await waitFor(() =>
      expect(within(peek).getByRole("textbox", { name: "Title" })).toHaveValue("Staged title"),
    );

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      args: {
        changesetId: "c1",
        op: { opType: "update", targetId: "i1", patch: { priority: 2 } },
      },
    });
  });

  it("opens one dialog per request", async () => {
    capturedRegistry = null;
    renderInSync(
      <CommandRegistryProvider>
        <RequestButton />
        <OverlayPage registerCommand />
      </CommandRegistryProvider>,
      await seed(),
    );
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
    renderInSync(
      <CommandRegistryProvider>
        <RequestButton />
        <OverlayPage initialNewIssue={{ teamId: TEAM_ID }} />
      </CommandRegistryProvider>,
      await seed(),
    );
    await waitFor(() => expect(capturedRegistry).not.toBeNull());
    let result = true;
    act(() => {
      result = capturedRegistry!.request("new-issue");
    });
    expect(result).toBe(false);
    expect(screen.getAllByRole("dialog", { name: /New issue/ })).toHaveLength(1);
  });

  it("starts the new-issue command assigned to the member, while a column + keeps its defaults", async () => {
    const user = userEvent.setup();
    const store = await seed();
    renderInSync(
      <CommandRegistryProvider>
        <RequestButton />
        <TeamIssues
          workspaceId="w1"
          team={{ teamId: TEAM_ID, name: "Core", key: "CORE", defaultStatusId: "s1" }}
          isAdmin={false}
          layout="board"
          peek={undefined}
          onSearchChange={vi.fn()}
          onLeave={vi.fn()}
        />
      </CommandRegistryProvider>,
      store,
    );
    await screen.findByRole("button", { name: /Add issue to Todo/ });
    act(() => {
      expect(capturedRegistry!.request("new-issue")).toBe(true);
    });
    let dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: Ada Lovelace" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /Add issue to Todo/ }));
    dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Assignee: No assignee" })).toBeVisible();
  });

  it("reports a team outside the replica as not available here and opens the team route", async () => {
    const user = userEvent.setup();
    const onOpenFull = vi.fn();
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    renderInSync(
      <OverlayPage initialPeek={{ teamId: TEAM_ID, issueId: "i1" }} onOpenFull={onOpenFull} />,
      store,
    );
    expect(await screen.findByText("Not available here")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open in team" }));
    expect(onOpenFull).toHaveBeenCalledWith({ teamId: TEAM_ID, issueId: "i1" });
  });

  it("uses the Spanish catalog for the unavailable states", async () => {
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    renderInSync(
      <I18nProvider initialLocale="es" messagesByLocale={messages}>
        <TranslatedUiCopy>
          <OverlayPage initialPeek={{ teamId: TEAM_ID, issueId: "i1" }} />
        </TranslatedUiCopy>
      </I18nProvider>,
      store,
    );
    expect(await screen.findByText("No está disponible aquí")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cerrar" })).toBeInTheDocument();
  });

  it("closes the peek on Escape and copies the branch with the shortcut", async () => {
    const user = userEvent.setup();
    renderInSync(<OverlayPage initialPeek={{ teamId: TEAM_ID, issueId: "i1" }} />, await seed());
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    fireEvent.keyDown(document, { key: ">", code: "Period", shiftKey: true, ctrlKey: true });
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe("feat/niw-1-issue-i1"),
    );
    const close = within(peek).getByRole("button", { name: "Close peek" });
    close.focus();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(document.querySelector('[data-row="i1"]')).toHaveFocus();
  });

  it("keeps the drawer mounted while it leaves and ends it on transitionend", async () => {
    renderInSync(<OverlayPage />, await seed());
    await screen.findByRole("button", { name: "Open issue" });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Open issue" }));
    });
    await screen.findByRole("complementary", { name: "Issue peek" });
    const aside = () => document.querySelector<HTMLElement>('aside[aria-label="Issue peek"]');
    act(() => {
      fireEvent.click(
        within(screen.getByRole("complementary", { name: "Issue peek" })).getByRole("button", {
          name: "Close peek",
        }),
      );
    });
    expect(aside()).not.toBeNull();
    act(() => {
      fireEvent.transitionEnd(aside()!);
    });
    expect(aside()).toBeNull();
  });

  it("sorts statuses by position for the form and its default status", async () => {
    const user = userEvent.setup();
    const store = await seed([
      row("statuses", "s0", TEAM_SCOPE, {
        teamId: TEAM_ID,
        name: "Backlog",
        category: "unstarted",
        position: -1,
      }),
      row("teams", TEAM_ID, "ws", { name: "Core", key: "CORE" }),
    ]);
    renderInSync(<OverlayPage initialNewIssue={{ teamId: TEAM_ID }} />, store);
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    const status = within(dialog).getByRole("combobox", { name: "Status: Backlog" });
    expect(status).toBeVisible();
    await user.click(status);
    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual(["Backlog", "Todo"]);
  });

  it("skips getWorkspace until the workspace id is known", async () => {
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", TEAM_SCOPE] });
    await store.applyBatch({
      upserts: [
        row("statuses", "s1", TEAM_SCOPE, {
          teamId: TEAM_ID,
          name: "Todo",
          category: "unstarted",
          position: 0,
        }),
        issueRow("i1", 1, { title: "Issue i1", sortKey: "a0" }),
      ],
      deletes: [],
      cursor: { scopeKey: TEAM_SCOPE, seq: 1 },
    });
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "ws", seq: 1 } });
    renderInSync(<OverlayPage initialPeek={{ teamId: TEAM_ID, issueId: "i1" }} />, store);
    await screen.findByRole("complementary", { name: "Issue peek" });
    const workspaceQueries = mocks.queries.filter(
      (queryKey) => getFunctionName(queryKey[1] as never) === "workspaces:getWorkspace",
    );
    expect(workspaceQueries.length).toBeGreaterThan(0);
    expect(workspaceQueries.every((queryKey) => queryKey[2] === "skip")).toBe(true);
  });

  it("returns focus after switching to another issue inside the peek", async () => {
    const user = userEvent.setup();
    let switchPeek: ((peek: IssuePeekRequest | null) => void) | null = null;
    const store = await seed([issueRow("i2", 2, { title: "Issue i2", sortKey: "a1" })]);
    renderInSync(
      <OverlayPage
        initialPeek={{ teamId: TEAM_ID, issueId: "i1" }}
        onPeekControl={(setter) => {
          switchPeek = setter;
        }}
      />,
      store,
    );
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    within(peek).getByRole("button", { name: "Close peek" }).focus();
    act(() => switchPeek!({ teamId: TEAM_ID, issueId: "i2" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("complementary", { name: "Issue peek" })).getByRole("textbox", {
          name: "Title",
        }),
      ).toHaveValue("Issue i2"),
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(document.querySelector('[data-row="i1"]')).toHaveFocus();
  });

  it("opens a New issue form for another team while a peek is open", async () => {
    const otherTeamId = "0190a000-0000-7000-8000-000000000002";
    const otherScope = `team:${otherTeamId}`;
    const store = await seed([
      row("teams", otherTeamId, "ws", { name: "Ops", key: "OPS", defaultStatusId: "so" }),
      row("statuses", "so", otherScope, {
        teamId: otherTeamId,
        name: "Open",
        category: "unstarted",
        position: 0,
      }),
    ]);
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", TEAM_SCOPE, otherScope] });
    await store.applyBatch({
      upserts: [],
      deletes: [],
      cursor: { scopeKey: otherScope, seq: 1 },
    });
    renderInSync(
      <OverlayPage
        initialPeek={{ teamId: TEAM_ID, issueId: "i1" }}
        initialNewIssue={{ teamId: otherTeamId }}
      />,
      store,
    );
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeInTheDocument();
  });

  it("follows later changes of draft mode", async () => {
    const user = userEvent.setup();
    function ToggleDraftPage() {
      const [mode, setMode] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setMode((value) => !value)}>
            Toggle draft mode
          </button>
          <IssueOverlays
            peek={{ teamId: TEAM_ID, issueId: "i1" }}
            draftMode={mode}
            onClosePeek={() => {}}
            onCloseNewIssue={() => {}}
          />
        </div>
      );
    }
    const store = await seed([
      row("changesets", "c1", "user:m1", {
        status: "open",
        name: "Draft",
        ownerMemberId: "m1",
        opCount: 0,
        updatedAt: 10,
      }),
    ]);
    const { engine } = renderInSync(<ToggleDraftPage />, store);
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await user.click(screen.getByRole("button", { name: "Toggle draft mode" }));
    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      args: { changesetId: "c1" },
    });
  });

  it("opens a sub-issue in the overlay peek without a full-page route", async () => {
    const user = userEvent.setup();
    const store = await seed([
      issueRow("i2", 2, { title: "Child issue", parentIssueId: "i1", sortKey: "a1" }),
    ]);
    renderInSync(<OverlayPage initialPeek={{ teamId: TEAM_ID, issueId: "i1" }} />, store);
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

  it("closes an unavailable New issue form that has no peek", async () => {
    const user = userEvent.setup();
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    renderInSync(<OverlayPage initialNewIssue={{ teamId: TEAM_ID }} />, store);
    await screen.findByText("Not available here");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Not available here")).not.toBeInTheDocument();
  });
});
