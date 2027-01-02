import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { CommandRegistryProvider, useCommandRegistry } from "@rumik/web-ui";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { useState, type ReactNode } from "react";
import { Toaster, toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { renderInSync, row } from "../../issues/__tests__/replicaFixtures";

const h = vi.hoisted(() => ({ online: true, createDoc: vi.fn() }));
const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: ReactNode }) => <a href="#link">{children}</a>,
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: undefined }) }));
const convexClient = vi.hoisted(() => ({
  connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  query: vi.fn(async (): Promise<unknown> => null),
  mutation: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ taken: true })),
}));
vi.mock("convex/react", () => ({
  useConvex: () => convexClient,
  useMutation: () => vi.fn(async () => ({})),
}));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => h.online }));
vi.mock("@/components/command-menu/use-create-private-doc", () => ({
  useCreatePrivateDoc: () => h.createDoc,
}));
vi.mock("@/components/directory/directory-support", () => ({
  useWorkspaceAgents: () => [],
}));
const overlay = vi.hoisted(() => ({
  current: null as null | {
    slug?: string;
    peek?: { issueId: string } | null;
    onOpenDoc?: (target: { docId: string; teamKey?: string }, options: { newTab: boolean }) => void;
  },
}));
vi.mock("@/components/issues/issue-overlays", () => ({
  IssueOverlays: (props: {
    slug?: string;
    peek?: { issueId: string } | null;
    onOpenDoc?: (target: { docId: string; teamKey?: string }, options: { newTab: boolean }) => void;
  }) => {
    overlay.current = props;
    return <div>Peek of {props.peek?.issueId}</div>;
  },
}));

import { HomeScreen } from "../home-screen";
import { HomeShellContext } from "../home-shell-context";

// Wednesday 2026-12-16 09:00 UTC. Only `Date` is faked so the replica reads keep real timers.
const NOW = Date.UTC(2026, 11, 16, 9, 0, 0);
const SCOPES = ["ws", "user:M", "team:T"];

async function seed(
  store: MemoryLocalStore,
  options: { ready?: string[]; extra?: LocalRow[] } = {},
) {
  const upserts: LocalRow[] = [
    row("workspaces", "W", "ws", { issuePrefix: "RMK", timezone: "UTC" }),
    row("teams", "T", "ws", { key: "WEB", name: "Web" }),
    row("members", "M", "ws", { displayName: "Cris Sot", status: "active" }),
    row("statuses", "s-doing", "team:T", { name: "In Progress", category: "started", position: 1 }),
    ...(options.extra ?? []),
    ...SCOPES.map((scope) =>
      row("syncSchema", scope, scope, { tables: ["issues", "issueLeases", "docs", "sprints"] }),
    ),
  ];
  await store.setAccessState({ accessVersion: 1, scopes: SCOPES });
  await store.applyBatch({ upserts, deletes: [] });
  for (const scope of options.ready ?? SCOPES) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
  }
}

const issue = (id: string, number: number, data: Record<string, unknown> = {}) =>
  row("issues", id, "team:T", {
    teamId: "T",
    number,
    statusId: "s-doing",
    priority: 2,
    labelIds: [],
    title: `Issue ${id}`,
    assigneeMemberId: "M",
    updatedAt: NOW - 6 * 60_000,
    ...data,
  });

const TEAMMATE = row("members", "B", "ws", { displayName: "Grace Hopper", status: "active" });
const MY_TEAM = row("teamMembers", "tm1", "ws", { teamId: "T", memberId: "M" });
const TODO = row("statuses", "s-todo", "team:T", {
  name: "Todo",
  category: "unstarted",
  position: 0,
});
const free = issue("u", 9, {
  title: "Nobody has this",
  assigneeMemberId: undefined,
  statusId: "s-todo",
});

let box = { width: 1280, height: 800 };
class SizedResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback(
      [{ contentRect: box } as unknown as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  box = { width: 1280, height: 800 };
  h.online = true;
  vi.stubGlobal("ResizeObserver", SizedResizeObserver);
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
  toast.dismiss();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const home = async (extra: LocalRow[] = [], filter?: "assigned" | "created") => {
  const store = new MemoryLocalStore();
  await seed(store, { extra });
  return renderInSync(
    <>
      <HomeScreen slug="acme" workspaceId="w1" filter={filter} />
      <Toaster />
    </>,
    store,
  );
};
const tabNamed = (name: RegExp) => screen.findByRole("tab", { name });
const writes = (view: Awaited<ReturnType<typeof home>>) =>
  view.engine.write.mock.calls.map(([input]) => input as { fn: string; args: unknown });

describe("Home", () => {
  it("has no axe violations", async () => {
    await home();
    await screen.findAllByRole("heading");
    await expectNoAxeViolations(document.body);
  });

  it("shows no empty state before the scopes are ready", async () => {
    const store = new MemoryLocalStore();
    await seed(store, { ready: ["ws"] });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    expect(await screen.findByRole("status", { name: "Loading your issues" })).toBeInTheDocument();
    expect(screen.queryByRole("tabpanel")).toBeNull();
  });

  it("does not build a due date formatter per row", async () => {
    const Real = Intl.DateTimeFormat;
    let dayLabelFormatters = 0;
    Intl.DateTimeFormat = class extends Real {
      constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
        super(locales, options);
        if (options?.weekday === "short" && options.day === "numeric" && !options.month) {
          dayLabelFormatters += 1;
        }
      }
    } as typeof Intl.DateTimeFormat;
    try {
      await home(
        Array.from({ length: 50 }, (_, index) =>
          issue(`d${index}`, index + 1, { dueDate: "2027-01-15" }),
        ),
        "assigned",
      );
      await screen.findByRole("button", { name: "Issue d0" });
      expect(dayLabelFormatters).toBeLessThanOrEqual(1);
    } finally {
      Intl.DateTimeFormat = Real;
    }
  });

  it("greets the member and opens Today by default", async () => {
    await home([issue("a", 1, { dueDate: "2026-12-16" })]);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Good morning, Cris" }),
    ).toBeVisible();
    expect(await tabNamed(/Today/)).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("button", { name: "Issue a" })).toBeVisible();
  });

  it.each([
    ["assigned", /Assigned/],
    ["created", /Created/],
  ] as const)(
    "opens the %s tab from the URL and keeps the URL on a tab change",
    async (filter, name) => {
      await home([issue("a", 1)], filter);
      expect(await tabNamed(name)).toHaveAttribute("aria-selected", "true");
      fireEvent.click(await tabNamed(/Today/));
      expect(await tabNamed(/Today/)).toHaveAttribute("aria-selected", "true");
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it("opens an issue over Home and closes it with Escape", async () => {
    await home([issue("a", 1)], "assigned");
    fireEvent.click(await screen.findByRole("button", { name: "Issue a" }));
    const peek = await screen.findByRole("complementary", { name: "Issue" });
    expect(within(peek).getByText("Peek of a")).toBeInTheDocument();
    expect(peek.style.width).not.toBe("100%");
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Issue" })).toBeNull());
  });

  it("opens an inbox issue's peek with its notification team when the issue row is not in the replica", async () => {
    const store = new MemoryLocalStore();
    await seed(store, {
      extra: [
        TEAMMATE,
        row("notifications", "n1", "user:M", {
          workspaceId: "w1",
          recipientMemberId: "M",
          actorMemberId: "B",
          kind: "assigned",
          bucket: "waiting",
          issueId: "missing",
          teamId: "T",
          issueKey: "RMK-9",
          issueTitle: "Not here",
          createdAt: NOW,
          updatedAt: NOW,
        }),
      ],
    });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    fireEvent.click(await screen.findByRole("button", { name: /Grace Hopper/ }));
    expect(await screen.findByText("Peek of missing")).toBeInTheDocument();
  });

  it("gives the peek the full width on a phone", async () => {
    box = { width: 390, height: 800 };
    await home([issue("a", 1)], "assigned");
    fireEvent.click(await screen.findByRole("button", { name: "Issue a" }));
    const peek = await screen.findByRole("complementary", { name: "Issue" });
    expect(peek.style.width).toBe("100%");
  });

  it("keeps the open issue in the route search and writes it back on open and close", async () => {
    const onPeekChange = vi.fn();
    function RoutedHome() {
      const [peek, setPeek] = useState<string | undefined>(undefined);
      return (
        <HomeScreen
          slug="acme"
          workspaceId="w1"
          filter="assigned"
          peek={peek}
          onPeekChange={(next) => {
            setPeek(next);
            onPeekChange(next);
          }}
        />
      );
    }
    const store = new MemoryLocalStore();
    await seed(store, { extra: [issue("a", 1)] });
    renderInSync(<RoutedHome />, store);
    fireEvent.click(await screen.findByRole("button", { name: "Issue a" }));
    const peek = await screen.findByRole("complementary", { name: "Issue" });
    expect(within(peek).getByText("Peek of a")).toBeInTheDocument();
    expect(onPeekChange).toHaveBeenLastCalledWith("a");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Issue" })).toBeNull());
    expect(onPeekChange).toHaveBeenLastCalledWith(undefined);
  });

  it("restores the peek from the route search", async () => {
    const store = new MemoryLocalStore();
    await seed(store, { extra: [issue("a", 1)] });
    renderInSync(
      <HomeScreen slug="acme" workspaceId="w1" peek="a" onPeekChange={vi.fn()} />,
      store,
    );
    expect(await screen.findByText("Peek of a")).toBeInTheDocument();
  });

  it("opens a document from the Home peek in the app, and in a new tab for the new-tab action", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const store = new MemoryLocalStore();
    await seed(store, { extra: [issue("a", 1)] });
    renderInSync(
      <HomeScreen slug="acme" workspaceId="w1" peek="a" onPeekChange={vi.fn()} />,
      store,
    );
    await screen.findByText("Peek of a");
    expect(overlay.current?.slug).toBe("acme");

    overlay.current!.onOpenDoc!({ docId: "d1", teamKey: "WEB" }, { newTab: false });
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey/docs",
      params: { slug: "acme", teamKey: "WEB" },
      search: { doc: "d1", tab: "editor" },
    });

    overlay.current!.onOpenDoc!({ docId: "d2" }, { newTab: false });
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/docs",
      params: { slug: "acme" },
      search: { doc: "d2", tab: "editor" },
    });

    overlay.current!.onOpenDoc!({ docId: "d1", teamKey: "WEB" }, { newTab: true });
    expect(open).toHaveBeenCalledWith(
      "/w/acme/team/WEB/docs?doc=d1&tab=editor",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("lists the 5 newest private notes and opens one on the Notes screen", async () => {
    const notes = Array.from({ length: 6 }, (_, index) =>
      row("notes", `n${index + 1}`, "user:M", {
        title: `Note ${index + 1}`,
        mode: "quick",
        tags: [],
        updatedAt: NOW - (index + 1) * 1000,
        createdAt: NOW - (index + 1) * 1000,
      }),
    );
    await home(notes);
    fireEvent.click(await screen.findByRole("button", { name: /Note 1/ }));
    expect(screen.queryByText("Note 6")).toBeNull();
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/notes",
      params: { slug: "acme" },
      search: { note: "n1" },
    });
  });

  it("creates a quick note and stays on Home", async () => {
    const view = await home();
    const field = await screen.findByRole("textbox", { name: "Quick note, only you can see it" });
    fireEvent.change(field, { target: { value: "Remember this" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(writes(view)).toContainEqual(expect.objectContaining({ fn: "notes:createNote" })),
    );
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("Take on the web Home", () => {
  const rows = [MY_TEAM, TEAMMATE, TODO, free];
  const take = () => screen.findByRole("button", { name: "Take RMK-9" });

  it("is disabled offline with the reason", async () => {
    h.online = false;
    await home(rows);
    expect(await take()).toBeDisabled();
    expect(await take()).toHaveAttribute("title", "This needs a connection.");
    expect(convexClient.mutation).not.toHaveBeenCalled();
  });

  it("moves the issue to Today at once and Undo gives it back", async () => {
    const view = await home(rows);
    fireEvent.click(await take());
    const today = await screen.findByRole("tabpanel", { name: /Today/ });
    expect(await within(today).findByRole("button", { name: "Nobody has this" })).toBeVisible();
    expect(convexClient.mutation).toHaveBeenCalledWith(
      api.issues.takeIssue,
      expect.objectContaining({ issueId: "u" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(writes(view)).toContainEqual(
        expect.objectContaining({
          fn: "issues:updateIssue",
          args: expect.objectContaining({
            patch: { assigneeMemberId: null, sprintId: null },
          }),
        }),
      ),
    );
    expect(await take()).toBeVisible();
  });

  it("sends the Undo of a Take still in flight once the server answers", async () => {
    let answer: (value: unknown) => void = () => {};
    convexClient.mutation.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    const view = await home(rows);
    fireEvent.click(await take());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(writes(view).some((write) => write.fn === "issues:updateIssue")).toBe(false);
    await waitFor(() => expect(convexClient.mutation).toHaveBeenCalled());
    answer({ taken: true });
    await waitFor(() =>
      expect(writes(view)).toContainEqual(expect.objectContaining({ fn: "issues:updateIssue" })),
    );
  });

  it("shows who has the issue when the Take is lost", async () => {
    convexClient.mutation.mockResolvedValueOnce({ taken: false, assigneeMemberId: "B" });
    await home(rows);
    fireEvent.click(await take());
    expect(await screen.findByText("Grace Hopper has it")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Take RMK-9" })).toBeNull();
    const today = screen.getByRole("tabpanel", { name: /Today/ });
    expect(within(today).queryByRole("button", { name: "Nobody has this" })).toBeNull();
  });
});

function Press() {
  const registry = useCommandRegistry();
  return (
    <button type="button" onClick={() => registry?.request("new-issue", { wait: false })}>
      press C
    </button>
  );
}

describe("C on Home with no team", () => {
  it("opens the New menu, which says why", async () => {
    const openNewMenu = vi.fn();
    const store = new MemoryLocalStore();
    await seed(store);
    renderInSync(
      <HomeShellContext.Provider
        value={{
          teams: [],
          pins: [],
          resetToken: 0,
          newIssueRequest: null,
          openNewMenu,
          openPin: () => {},
        }}
      >
        <CommandRegistryProvider>
          <HomeScreen slug="acme" workspaceId="w1" />
          <Press />
        </CommandRegistryProvider>
      </HomeShellContext.Provider>,
      store,
    );
    await screen.findByRole("heading", { level: 1 });
    fireEvent.click(screen.getByRole("button", { name: "press C" }));
    expect(openNewMenu).toHaveBeenCalledOnce();
  });
});
