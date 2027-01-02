import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { useEffect } from "react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
} from "../../issues/__tests__/replicaFixtures";

/** The member's teams `listTeams` answers; a test with several sets more. */
let liveTeams: { teamId: string; key: string; name: string; isMember: boolean; myRole?: string }[] =
  [];
let liveWorkspaces = [{ workspaceId: "w1", slug: "acme", name: "Acme" }];
let subscribedQueries: string[] = [];
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => {
    if (options.queryKey[0] === "usage-availability") {
      subscribedQueries.push("usage-availability");
      return { data: undefined };
    }
    const name = getFunctionName(options.queryKey[1] as never);
    subscribedQueries.push(name);
    const data: Record<string, unknown> = {
      "teams:listTeams": liveTeams,
      "auth:getCurrentUser": { email: "ada@example.com", name: "Ada Lovelace" },
      "workspaces:listMyWorkspaces": liveWorkspaces,
    };
    return { data: data[name], error: null };
  },
}));
/** What `useCalendar` answers instead of the replica's roster, which this fixture does not seed. */
let calendarLanes: unknown = null;
vi.mock("@rumik/sync-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rumik/sync-react")>();
  return {
    ...actual,
    useCalendar: (options?: { enabled?: boolean }) => {
      const real = actual.useCalendar(options);
      return calendarLanes === null ? real : { state: "ready", lanes: calendarLanes };
    },
  };
});
const convexClient = vi.hoisted(() => ({
  connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  query: vi.fn(async (): Promise<unknown> => null),
  mutation: vi.fn(async (): Promise<unknown> => ({ rev: 1 })),
}));
vi.mock("convex/react", () => ({ useConvex: () => convexClient }));
const signingOut = vi.hoisted(() => ({
  mutateAsync: vi.fn(async () => {}),
  beforeLeaving: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@/hooks/use-session", () => ({
  useSignOut: (beforeLeaving?: () => Promise<void>) => {
    signingOut.beforeLeaving = beforeLeaving;
    return { mutateAsync: signingOut.mutateAsync };
  },
}));
/** The footer is drawn by the shell itself, so its renders are the shell's. */
const shell = vi.hoisted(() => ({ renders: 0 }));
vi.mock("@/components/sync/sync-footer", () => ({
  SyncFooter: () => {
    shell.renders += 1;
    return <div>Sync footer</div>;
  },
}));
vi.mock("@/components/sync/session-ended-notice", () => ({
  SessionEndedNotice: () => <div>Session notice</div>,
}));
vi.mock("@/components/home/getting-started", () => ({
  useWebSetup: () => ({ dialog: null, listAbsent: false }),
}));
vi.mock("@/components/docs/docs-panel", () => ({
  DocsPanel: ({ teamKey }: { teamKey?: string }) => (
    <div>Docs explorer {teamKey ?? "workspace"}</div>
  ),
}));
vi.mock("@/components/command-menu/workspace-commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/command-menu/workspace-commands")>()),
  // The real menu owns the `C`/`N` listeners (covered in its own test); the shell only hands it
  // the create-issue and onNewMenu callbacks.
  WorkspaceCommandMenu: ({
    open,
    onCreateIssue,
    onNewMenu,
  }: {
    open?: boolean;
    onCreateIssue: () => void;
    onNewMenu: () => void;
  }) => {
    useEffect(() => {
      const onKey = (event: KeyboardEvent) => {
        // Like the real key helpers: a key something already handled (a chord's) is not ours.
        if (event.defaultPrevented) return;
        if (event.key === "c") onCreateIssue();
        else if (event.key === "n") onNewMenu();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [onCreateIssue, onNewMenu]);
    return open ? <div>Command menu open</div> : null;
  },
}));

import { useCommandHandler } from "@rumik/web-ui";
import { WorkspaceShell } from "../workspace-shell";

const newIssueHandler = vi.fn();
function IssuesScreen() {
  useCommandHandler("new-issue", newIssueHandler);
  return <p>Issues screen</p>;
}

const homeNewIssueHandler = vi.fn();
function HomeStub() {
  useCommandHandler("new-issue", homeNewIssueHandler);
  return <p>Home screen</p>;
}

const issuesSearch = (search: Record<string, unknown>) => ({
  layout: search.layout === "list" || search.layout === "calendar" ? search.layout : "board",
  peek: typeof search.peek === "string" ? search.peek : undefined,
  view: typeof search.view === "string" && search.view !== "" ? search.view : undefined,
});
const docsSearch = (search: Record<string, unknown>) => ({
  doc: typeof search.doc === "string" ? search.doc : undefined,
  tab: search.tab === "table" ? "table" : "editor",
});

async function mount(
  initial: string,
  {
    isAdmin = false,
    extraTeams = [] as { id: string; key: string; name: string }[],
    notifications = [] as ReturnType<typeof row>[],
    prefs = {} as Record<string, unknown>,
  } = {},
) {
  liveTeams = [
    ...liveTeams,
    ...extraTeams.map((team) => ({
      teamId: team.id,
      key: team.key,
      name: team.name,
      isMember: true,
    })),
  ];
  const root = createRootRoute({
    component: () => (
      <WorkspaceShell slug="acme" workspaceId="w1" workspaceName="Acme" isAdmin={isAdmin}>
        <Outlet />
      </WorkspaceShell>
    ),
  });
  const page = (label: string) => () => <p>{label}</p>;
  const routes = [
    createRoute({ getParentRoute: () => root, path: "/w/$slug", component: HomeStub }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/today",
      component: page("Today screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/this-week",
      component: page("Week screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/inbox",
      component: page("Inbox screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/docs",
      validateSearch: docsSearch,
      component: page("Docs screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/notes",
      component: page("Notes screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/calendar",
      validateSearch: (search: Record<string, unknown>) =>
        typeof search.sprint === "string" ? { sprint: search.sprint } : {},
      component: page("Calendar screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/team/$teamKey/docs",
      validateSearch: docsSearch,
      component: page("Team docs screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/team/$teamKey/issues",
      validateSearch: issuesSearch,
      component: IssuesScreen,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/team/$teamKey/sprints",
      component: page("Sprints screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/team/$teamKey/settings",
      component: page("Team settings screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/team/$teamKey/settings/statuses",
      component: page("Team statuses screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/team/$teamKey",
      component: page("Team overview"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/workspace",
      component: page("Workspace screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/preferences",
      component: page("Preferences screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/settings/agents",
      component: page("Agents screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/onboarding",
      component: page("Onboarding screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/settings/general",
      component: page("General settings screen"),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/settings/members",
      component: page("Members screen"),
    }),
  ];
  const history = createMemoryHistory({ initialEntries: [initial] });
  const router = createRouter({ routeTree: root.addChildren(routes), history });
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [], "user:m1");
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", { key: "CORE", name: "Core" }),
      ...extraTeams.map((team) => row("teams", team.id, "ws", { key: team.key, name: team.name })),
      ...notifications,
      row("memberPrefs", "m1", "user:m1", { memberId: "m1", ...prefs }),
    ],
    deletes: [],
  });
  const rendered = renderInSync(<RouterProvider router={router} />, store);
  await screen.findByRole("navigation", { name: "Areas" });
  return { router, history, store, engine: rendered.engine, emit: rendered.emit };
}

const rail = () => screen.getByRole("navigation", { name: "Areas" });
const selectedArea = () =>
  within(rail())
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.getAttribute("aria-label"));

beforeEach(() => {
  vi.clearAllMocks();
  subscribedQueries = [];
  liveTeams = [{ teamId: TEAM_ID, key: "CORE", name: "Core", isMember: true }];
  liveWorkspaces = [{ workspaceId: "w1", slug: "acme", name: "Acme" }];
  calendarLanes = null;
  window.localStorage.clear();
});

describe("the web rail shell (AC2)", () => {
  it("has no axe violations", async () => {
    await mount("/w/acme");
    await expectNoAxeViolations(document.body);
  });

  it("shows the workspace switcher, then New, the six areas, Search, Settings and the account", async () => {
    await mount("/w/acme");
    const names = Array.from(rail().querySelectorAll("a, button")).map((el) =>
      el.getAttribute("aria-label"),
    );
    expect(names).toEqual([
      "Acme, switch workspace",
      "New",
      "Home",
      "Inbox",
      "Issues",
      "Docs",
      "Notes",
      "Calendar",
      "Search",
      "Settings",
      "Account",
    ]);
  });

  it("signs out from the account menu with the step that erases the open replica", async () => {
    const user = userEvent.setup();
    const { store, engine } = await mount("/w/acme");
    Object.assign(engine, { idle: async () => {} });

    await user.click(within(rail()).getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => expect(signingOut.mutateAsync).toHaveBeenCalledTimes(1));
    await act(async () => void (await signingOut.beforeLeaving?.()));

    expect(await store.listRows("teams")).toEqual([]);
  });

  const unsyncedButUncounted = [
    {
      name: "a note draft",
      seed: (store: MemoryLocalStore) =>
        store.putOfflineNoteDraft({
          noteId: "n1",
          scopeKey: "user:m1",
          baseBodyRev: 0,
          baseContent: {},
          draftContent: {},
          updatedAt: 1,
        }),
    },
    {
      name: "a refused change",
      seed: (store: MemoryLocalStore) =>
        store.reject(
          {
            operationId: "op-1",
            fn: "issues:updateIssue",
            args: {},
            scopeKey: TEAM_SCOPE,
            createdAt: 1,
            attempts: 1,
          },
          "CONFLICT",
          "Changed elsewhere",
          2,
        ),
    },
  ];

  it.each(unsyncedButUncounted)("asks before a sign-out deletes $name", async ({ seed }) => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { store } = await mount("/w/acme");
    await seed(store);

    await user.click(within(rail()).getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));

    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith(
        "Changes and drafts that have not synced may be only on this device. They will be lost. Sign out anyway?",
      ),
    );
    expect(signingOut.mutateAsync).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("opens the workspace switcher from the rail and switches workspaces and footer routes", async () => {
    const user = userEvent.setup();
    liveWorkspaces = [
      { workspaceId: "w1", slug: "acme", name: "Acme" },
      { workspaceId: "w2", slug: "beta", name: "Beta" },
    ];
    const { router } = await mount("/w/acme");

    const trigger = within(rail()).getByTestId("workspace-switcher-trigger");
    expect(trigger).toHaveAccessibleName("Acme, switch workspace");
    await user.click(trigger);
    expect(await screen.findByText("Workspaces on this device")).toBeInTheDocument();
    const switcher = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
    expect(within(switcher).getByRole("button", { name: /^Acme/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(within(switcher).getByRole("button", { name: /^Beta/ })).toBeInTheDocument();

    await user.click(within(switcher).getByRole("button", { name: "Workspace settings" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/acme/settings/general"));

    await user.click(within(rail()).getByTestId("workspace-switcher-trigger"));
    await user.click(await screen.findByRole("button", { name: "+ Add a workspace" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/onboarding"));

    await user.click(within(rail()).getByTestId("workspace-switcher-trigger"));
    const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
    await user.click(within(popover).getByRole("button", { name: /^Beta/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/beta"));
  });

  it("puts every route in its area: the rail marks it and the panel is that area's", async () => {
    const { router } = await mount("/w/acme");
    expect(selectedArea()).toEqual(["Home"]);
    expect(screen.queryByRole("complementary", { name: "Home" })).toBeNull();

    const visit = async (to: string, area: string, screen_: string) => {
      await act(() => router.navigate({ to: to as never }));
      await screen.findByText(screen_);
      expect(selectedArea()).toEqual([area]);
    };
    await visit("/w/acme/today", "Home", "Today screen");
    expect(screen.getByRole("complementary", { name: "Home" })).toBeInTheDocument();
    await visit("/w/acme/inbox", "Inbox", "Inbox screen");
    await visit("/w/acme/team/CORE/issues", "Issues", "Issues screen");
    await visit("/w/acme/team/CORE/sprints", "Issues", "Sprints screen");
    await visit("/w/acme/settings/agents", "Settings", "Agents screen");
    await visit("/w/acme/docs", "Docs", "Docs screen");
    await visit("/w/acme/notes", "Notes", "Notes screen");
    await visit("/w/acme/team/CORE/docs", "Docs", "Team docs screen");
    await visit("/w/acme/calendar", "Calendar", "Calendar screen");
    await visit("/w/acme/workspace", "Settings", "Workspace screen");
    await visit("/w/acme/preferences", "Settings", "Preferences screen");
  });

  it("keeps view, peek and layout on a direct load, and through Back and Forward", async () => {
    const { router, history } = await mount(
      "/w/acme/team/CORE/issues?layout=list&peek=i9&view=my-active-work",
    );
    await screen.findByText("Issues screen");
    const search = () => router.state.location.search as Record<string, unknown>;
    expect(search()).toMatchObject({ layout: "list", peek: "i9", view: "my-active-work" });
    expect(selectedArea()).toEqual(["Issues"]);

    await act(() => router.navigate({ to: "/w/acme/docs" as never }));
    await screen.findByText("Docs screen");
    expect(selectedArea()).toEqual(["Docs"]);

    act(() => history.back());
    await screen.findByText("Issues screen");
    expect(selectedArea()).toEqual(["Issues"]);
    expect(search()).toMatchObject({ layout: "list", peek: "i9", view: "my-active-work" });

    act(() => history.forward());
    await screen.findByText("Docs screen");
    expect(selectedArea()).toEqual(["Docs"]);
  });

  it("navigates on a plain click and leaves a modified click to the browser", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme");
    const docs = within(rail()).getByRole("link", { name: "Docs" });
    expect(docs).toHaveAttribute("href", "/w/acme/docs?doc=&tab=editor".replace("doc=&", ""));
    fireEvent.click(docs, { metaKey: true });
    expect(router.state.location.pathname).toBe("/w/acme");
    await user.click(docs);
    await screen.findByText("Docs screen");
  });
});

describe("the Inbox rail item", () => {
  it("shows the unread count badge and opens the Inbox panel", async () => {
    await mount("/w/acme", {
      notifications: [
        row("notifications", "n1", "user:m1", {
          recipientMemberId: "m1",
          actorMemberId: "m2",
          kind: "assigned",
          bucket: "waiting",
          issueId: "i1",
          teamId: TEAM_ID,
          issueKey: "NIW-1",
          issueTitle: "Fix login",
          createdAt: 100,
          updatedAt: 100,
        }),
      ],
    });
    const dot = await screen.findByTestId("rail-inbox-dot");
    expect(dot).toBeEmptyDOMElement();
    const inbox = screen.getByTestId("rail-inbox");
    expect(inbox).not.toHaveAttribute("title");
    expect(inbox).toHaveAttribute("aria-label", "Inbox (1 unread)");
  });
});

describe("the Home panel (AC14)", () => {
  it("lists Today, Assigned to me and Created by me off Home, and opens Home's filter", async () => {
    const { router } = await mount("/w/acme/today");
    const panel = await screen.findByRole("complementary", { name: "Home" });
    for (const name of ["Today", "Assigned to me", "Created by me"]) {
      expect(within(panel).getByRole("link", { name: new RegExp(name) })).toBeInTheDocument();
    }
    // The filters replace the old "This week" row.
    expect(within(panel).queryByRole("link", { name: /This week/ })).toBeNull();

    await userEvent.click(within(panel).getByRole("link", { name: /Created by me/ }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ filter: "created" }));
    expect(screen.queryByRole("complementary", { name: "Home" })).toBeNull();
  });

  it("unpins a Home pin from its row", async () => {
    const user = userEvent.setup();
    const { engine } = await mount("/w/acme/today", {
      prefs: { pins: [{ kind: "team", teamId: TEAM_ID }] },
    });
    const panel = await screen.findByRole("complementary", { name: "Home" });
    await user.click(await within(panel).findByRole("button", { name: "Unpin Core" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalled());
    expect(engine.write.mock.calls[0]![0]).toMatchObject({
      fn: "memberPrefs:updateMemberPrefs",
      args: { pins: [] },
    });
  });
});

describe("the Issues panel (AC3)", () => {
  it("lists the member's teams, each opening to Issues, Sprints and Views", async () => {
    const user = userEvent.setup();
    await mount("/w/acme/team/CORE/issues");
    const panel = await screen.findByRole("complementary", { name: "Issues" });
    // Agents is a Settings page on the web.
    expect(within(panel).queryByRole("link", { name: "Agents" })).not.toBeInTheDocument();
    // The team the member is in is already open.
    expect(within(panel).getByRole("link", { name: /Issues/ })).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "Sprints" })).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "Views" })).toBeInTheDocument();
    // Teams are not rows of the rail anywhere.
    expect(within(rail()).queryByText("Core")).not.toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: /Core/ }));
    expect(within(panel).queryByRole("link", { name: "Sprints" })).not.toBeInTheDocument();
  });

  it("selects the Views row when the issues screen shows a view, else the Issues row", async () => {
    const { router } = await mount("/w/acme/team/CORE/issues");
    const panel = await screen.findByRole("complementary", { name: "Issues" });
    const selected = () =>
      within(panel)
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page")
        .map((link) => link.textContent?.replace(/\d+$/, ""));
    expect(selected()).toEqual(["Issues"]);
    await act(() =>
      router.navigate({
        to: "/w/acme/team/CORE/issues" as never,
        search: { view: "my-active-work" } as never,
      }),
    );
    await waitFor(() => expect(selected()).toEqual(["Views"]));
  });
});

describe("the Calendar panel (AC16)", () => {
  const lane = (teamId: string, sprints: { id: string; label: string }[]) => ({
    teamId,
    teamKey: "CORE",
    teamName: "Core",
    ready: true,
    zone: "UTC",
    today: "2026-12-19",
    canManage: false,
    sprints,
  });

  it("lists each team open with its sprints, and the sprint on screen is selected", async () => {
    calendarLanes = [
      lane(TEAM_ID, [
        { id: "s1", label: "Sprint 1" },
        { id: "s2", label: "Sprint 2" },
      ]),
    ];
    const { router } = await mount("/w/acme/calendar");
    const panel = await screen.findByRole("complementary", { name: "Calendar" });
    expect(within(panel).getByRole("link", { name: "Sprint 1" })).not.toHaveAttribute(
      "aria-current",
    );
    await act(() =>
      router.navigate({ to: "/w/acme/calendar" as never, search: { sprint: "s2" } as never }),
    );
    await waitFor(() =>
      expect(within(panel).getByRole("link", { name: "Sprint 2" })).toHaveAttribute(
        "aria-current",
        "page",
      ),
    );
    expect(within(panel).getByRole("link", { name: "Sprint 1" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("opens the sprint's detail through ?sprint= from its row", async () => {
    const user = userEvent.setup();
    calendarLanes = [lane(TEAM_ID, [{ id: "s1", label: "Sprint 1" }])];
    const { history } = await mount("/w/acme/calendar");
    const panel = await screen.findByRole("complementary", { name: "Calendar" });
    await user.click(within(panel).getByRole("link", { name: "Sprint 1" }));
    await waitFor(() => expect(history.location.search).toContain("sprint=s1"));
  });
});

describe("the Docs panel (AC4)", () => {
  it("is the docs explorer, scoped to the team on a team's docs, with no second sidebar", async () => {
    await mount("/w/acme/team/CORE/docs");
    const panel = await screen.findByRole("complementary", { name: "Docs" });
    expect(within(panel).getByText("Docs explorer CORE")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Workspace" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("complementary")).toHaveLength(1);
  });

  it("hides the whole panel with Ctrl+\\ on Docs only, and shows it again", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/docs");
    const explorer = await screen.findByText("Docs explorer workspace");
    await user.keyboard("{Control>}\\{/Control}");
    expect(explorer).not.toBeVisible();
    await user.keyboard("{Control>}\\{/Control}");
    expect(explorer).toBeVisible();

    await user.keyboard("{Control>}\\{/Control}");
    await act(() => router.navigate({ to: "/w/acme/workspace" as never }));
    await screen.findByText("Workspace screen");
    expect(await screen.findByRole("complementary", { name: "Settings" })).toBeVisible();
  });

  it("accepts extra Shift or Alt on Ctrl+\\ on Docs, as before", async () => {
    const user = userEvent.setup();
    await mount("/w/acme/docs");
    const explorer = await screen.findByText("Docs explorer workspace");
    await user.keyboard("{Control>}{Shift>}\\{/Shift}{/Control}");
    expect(explorer).not.toBeVisible();
    await user.keyboard("{Control>}{Alt>}\\{/Alt}{/Control}");
    expect(explorer).toBeVisible();
  });
});

describe("the Settings panel", () => {
  const settingsPanel = () => screen.findByRole("complementary", { name: "Settings" });
  const currentRows = () =>
    within(screen.getByRole("complementary", { name: "Settings" }))
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page")
      .map((link) => link.textContent);
  const SHARED_PAGES = [
    "Preferences",
    "Keyboard shortcuts",
    "Connected accounts",
    "Issues",
    "Docs",
    "General",
    "Members",
    "Teams",
    "Agents and keys",
  ];
  const ADMIN_PAGES = ["Integrations", "Usage"];

  it("lists every web page to an owner or admin, without asking about metering", async () => {
    await mount("/w/acme/preferences", { isAdmin: true });
    const panel = await settingsPanel();
    for (const name of [...SHARED_PAGES, ...ADMIN_PAGES]) {
      expect(within(panel).getByRole("link", { name })).toBeInTheDocument();
    }
    // The desktop's own pages are left out, not shown as placeholders.
    for (const name of ["Notes", "AI"]) {
      expect(within(panel).queryByRole("link", { name })).not.toBeInTheDocument();
    }
    expect(within(panel).getByRole("link", { name: "Connected accounts" })).toHaveAttribute(
      "href",
      "/w/acme/settings/accounts",
    );
    expect(subscribedQueries).not.toContain("usage-availability");
    expect(subscribedQueries).not.toContain("workspaces:getTrialQuotaUsage");
  });

  it("leaves Integrations and Usage out for a member", async () => {
    await mount("/w/acme/preferences");
    const panel = await settingsPanel();
    for (const name of SHARED_PAGES) {
      expect(within(panel).getByRole("link", { name })).toBeInTheDocument();
    }
    for (const name of ADMIN_PAGES) {
      expect(within(panel).queryByRole("link", { name })).not.toBeInTheDocument();
    }
  });

  it("marks the page on screen", async () => {
    const { router } = await mount("/w/acme/settings/agents", { isAdmin: true });
    await settingsPanel();
    expect(currentRows()).toEqual(["Agents and keys"]);
    await act(() => router.navigate({ to: "/w/acme/settings/general" as never }));
    await waitFor(() => expect(currentRows()).toEqual(["General"]));
  });

  it("lists an owner or admin every team, and a member only theirs", async () => {
    const other = { teamId: "t9", key: "OPS", name: "Operations", isMember: false };
    liveTeams = [...liveTeams, other];
    await mount("/w/acme/preferences", { isAdmin: true });
    const panel = await settingsPanel();
    expect(within(panel).getByRole("button", { name: /Operations/ })).toBeInTheDocument();
    // The other areas keep the member's own teams.
    await userEvent.click(within(rail()).getByRole("link", { name: "Issues" }));
    const issues = await screen.findByRole("complementary", { name: "Issues" });
    expect(within(issues).queryByText("Operations")).not.toBeInTheDocument();
  });

  it("does not list a member a team they are not in", async () => {
    liveTeams = [...liveTeams, { teamId: "t9", key: "OPS", name: "Operations", isMember: false }];
    await mount("/w/acme/preferences");
    const panel = await settingsPanel();
    expect(within(panel).getByRole("button", { name: /Core/ })).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: /Operations/ })).not.toBeInTheDocument();
  });

  it("opens a team's page from its row, staying in Settings", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/preferences", { isAdmin: true });
    const panel = await settingsPanel();
    await user.click(within(panel).getByRole("button", { name: /Core/ }));
    await user.click(within(panel).getByRole("link", { name: "Statuses" }));
    await screen.findByText("Team statuses screen");
    expect(router.state.location.pathname).toBe("/w/acme/team/CORE/settings/statuses");
    expect(selectedArea()).toEqual(["Settings"]);
    await waitFor(() => expect(currentRows()).toEqual(["Statuses"]));
  });

  it("opens a search result on its page, pointing at the setting", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/settings/agents");
    const panel = await settingsPanel();
    await user.type(within(panel).getByRole("combobox", { name: "Search settings" }), "week");
    await user.click(within(panel).getByRole("option", { name: /Week starts on/ }));
    await screen.findByText("Preferences screen");
    expect(router.state.location.hash).toBe("week-start");
  });
});

describe("the area chords (AC10, AC11)", () => {
  it("goes to Issues on G I, Inbox on G B, Docs on G D, Notes on G N, Settings on G S and Home on G H", async () => {
    const user = userEvent.setup();
    await mount("/w/acme/today");
    await user.keyboard("gb");
    await screen.findByText("Inbox screen");
    await user.keyboard("gi");
    await screen.findByText("Issues screen");
    await user.keyboard("gd");
    await screen.findByText("Docs screen");
    await user.keyboard("gn");
    await screen.findByText("Notes screen");
    await user.keyboard("gc");
    await screen.findByText("Calendar screen");
    await user.keyboard("gs");
    await screen.findByText("Preferences screen");
    await user.keyboard("gh");
    await screen.findByText("Home screen");
  });

  it("stands down while typing in a field and while a dialog is open", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/today");
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    await user.keyboard("gi");
    expect(router.state.location.pathname).toBe("/w/acme/today");
    input.remove();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    await user.keyboard("gi");
    expect(router.state.location.pathname).toBe("/w/acme/today");
    dialog.remove();
  });

  it("stands down while a shortcut is being recorded or a dirty-editor bar is up", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/today");
    for (const attribute of ["data-shortcut-capture", "data-shortcut-block"]) {
      const bar = document.createElement("div");
      bar.setAttribute(attribute, "");
      document.body.append(bar);
      await user.keyboard("gi");
      expect(router.state.location.pathname).toBe("/w/acme/today");
      bar.remove();
    }
  });

  it("does not treat a lone G or a G with a modifier as a chord", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/today");
    await user.keyboard("g");
    await user.keyboard("{Control>}i{/Control}");
    expect(router.state.location.pathname).toBe("/w/acme/today");
  });
});

describe("the rail's New, Search and account", () => {
  it("opens the command menu from Search", async () => {
    const user = userEvent.setup();
    await mount("/w/acme");
    await user.click(within(rail()).getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Command menu open")).toBeInTheDocument();
  });

  it("opens the New menu with Issue, Doc and Note: no Record a meeting", async () => {
    const user = userEvent.setup();
    await mount("/w/acme");
    await user.click(within(rail()).getByRole("button", { name: "New" }));
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("data-testid")),
    ).toEqual(["new-issue", "new-doc", "new-note"]);
  });

  it("creates a private note from New → Note and opens it on the Notes screen", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme");
    await user.click(within(rail()).getByRole("button", { name: "New" }));
    await user.click(await screen.findByTestId("new-note"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/acme/notes"));
    expect((router.state.location.search as { note?: string }).note).toEqual(expect.any(String));
  });

  it("starts an issue from New → Issue: on Issues the screen's composer opens, elsewhere it goes there first", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/team/CORE/issues");
    await screen.findByText("Issues screen");
    await user.click(within(rail()).getByRole("button", { name: "New" }));
    await user.click(await screen.findByTestId("new-issue"));
    expect(newIssueHandler).toHaveBeenCalledTimes(1);

    await act(() => router.navigate({ to: "/w/acme/today" as never }));
    await screen.findByText("Today screen");
    await user.click(within(rail()).getByRole("button", { name: "New" }));
    await user.click(await screen.findByTestId("new-issue"));
    await screen.findByText("Issues screen");
    // The request waits for the composer's screen to mount, then fires.
    await waitFor(() => expect(newIssueHandler).toHaveBeenCalledTimes(2));
  });

  it("creates an issue directly with C on a team screen, and G C still goes to Calendar", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/team/CORE/issues");
    await screen.findByText("Issues screen");
    await user.keyboard("c");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(newIssueHandler).toHaveBeenCalledTimes(1);

    await user.keyboard("gc");
    await screen.findByText("Calendar screen");
    expect(router.state.location.pathname).toBe("/w/acme/calendar");
    expect(newIssueHandler).toHaveBeenCalledTimes(1);
  });

  it("opens the New menu with N", async () => {
    const user = userEvent.setup();
    await mount("/w/acme/team/CORE/issues");
    await screen.findByText("Issues screen");
    await user.keyboard("n");
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(newIssueHandler).not.toHaveBeenCalled();
  });

  it("creates an issue on C off a team screen when the member has one team", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/inbox");
    await user.keyboard("c");
    await screen.findByText("Issues screen");
    expect(router.state.location.pathname).toBe("/w/acme/team/CORE/issues");
    await waitFor(() => expect(newIssueHandler).toHaveBeenCalledTimes(1));
  });

  it("opens the team picker on C with several teams and none on screen", async () => {
    const user = userEvent.setup();
    await mount("/w/acme/inbox", {
      extraTeams: [{ id: "t2", key: "DES", name: "Design" }],
    });
    await user.keyboard("c");
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByTestId("new-issue")).toBeInTheDocument();
    expect(newIssueHandler).not.toHaveBeenCalled();
  });

  it("asks which team when the member has several and none is on screen", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/inbox", {
      extraTeams: [{ id: "t2", key: "DES", name: "Design" }],
    });
    await user.click(within(rail()).getByRole("button", { name: "New" }));
    await user.click(await screen.findByTestId("new-issue"));
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByText("Which team?")).toBeInTheDocument();
    expect(newIssueHandler).not.toHaveBeenCalled();
    // Focus the row itself: arrow presses sent before the submenu has taken focus are lost under load.
    (await screen.findByTestId("new-issue-team-t2")).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/acme/team/DES/issues"));
    await waitFor(() => expect(newIssueHandler).toHaveBeenCalledTimes(1));
  });

  it("starts the issue in the team on screen when the member has several", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/team/CORE/issues", {
      extraTeams: [{ id: "t2", key: "DES", name: "Design" }],
    });
    await screen.findByText("Issues screen");
    await user.click(within(rail()).getByRole("button", { name: "New" }));
    await user.click(await screen.findByTestId("new-issue"));
    expect(newIssueHandler).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe("/w/acme/team/CORE/issues");
  });

  it("goes to the docs for New → Doc when no docs screen is mounted", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme/today");
    await user.click(within(rail()).getByRole("button", { name: "New" }));
    await user.click(await screen.findByTestId("new-doc"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/acme/docs"));
  });

  it("keeps the workspace overview link in the panel and the sync state in its foot", async () => {
    await mount("/w/acme/today");
    const panel = await screen.findByRole("complementary", { name: "Home" });
    const overview = within(panel).getByRole("link", { name: "Acme" });
    expect(overview).toHaveAttribute("href", "/w/acme/workspace");
    expect(within(panel).getByText("Sync footer")).toBeInTheDocument();
    // Outside the panel, so a narrow window that hides it still shows the notice.
    expect(within(panel).queryByText("Session notice")).not.toBeInTheDocument();
    expect(screen.getByText("Session notice")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Workspace" })).not.toBeInTheDocument();
  });

  it("hands C to Home's own new issue form and stays on Home", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme");
    await user.keyboard("c");
    await waitFor(() => expect(homeNewIssueHandler).toHaveBeenCalledTimes(1));
    expect(router.state.location.pathname).toBe("/w/acme");
  });

  it("reaches the workspace overview from the switcher while Home hides the panel", async () => {
    const user = userEvent.setup();
    const { router } = await mount("/w/acme");
    await user.click(within(rail()).getByRole("button", { name: "Acme, switch workspace" }));
    await user.click(await screen.findByRole("button", { name: "Workspace overview" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/acme/workspace"));
  });

  it("opens the account menu with the email, Preferences and Sign out", async () => {
    const user = userEvent.setup();
    await mount("/w/acme");
    await user.click(within(rail()).getByRole("button", { name: "Account" }));
    expect(await screen.findByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Preferences" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
  });

  it("warns before signing out while a document holds text that was never sent", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { store } = await mount("/w/acme");
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: TEAM_SCOPE,
      baseBodyRev: 1,
      baseContent: "before",
      draftContent: "after",
      updatedAt: 1,
    });
    await user.click(within(rail()).getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]?.[0]).toMatch(/Sign out anyway\?$/);
    confirm.mockRestore();
  });

  it("still asks before signing out when the drafts of this device cannot be read", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { store } = await mount("/w/acme");
    vi.spyOn(store, "listOfflineDrafts").mockRejectedValue(new Error("worker died"));
    await user.click(within(rail()).getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    confirm.mockRestore();
  });
});

describe("the web shell's render isolation", () => {
  it("renders again only when an issue change moves an open count", async () => {
    const { store, emit } = await mount("/w/acme");
    const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));
    const pull = async (data: Record<string, unknown>) => {
      await store.applyBatch({ upserts: [issueRow("i1", 3, data)], deletes: [] });
      await emit();
      await settle();
    };
    await pull({});
    await settle();

    shell.renders = 0;
    await pull({ title: "Renamed" });
    expect(shell.renders).toBe(0);

    await store.applyBatch({
      upserts: [
        row("statuses", "s2", TEAM_SCOPE, { teamId: TEAM_ID, name: "Done", category: "completed" }),
      ],
      deletes: [],
    });
    await pull({ statusId: "s2" });
    expect(shell.renders).toBeGreaterThan(0);
  });

  it("does not render again when an assigned issue is renamed", async () => {
    const { store, emit } = await mount("/w/acme");
    const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));
    const pull = async (data: Record<string, unknown>) => {
      await store.applyBatch({
        upserts: [issueRow("i1", 3, { assigneeMemberId: "m1", ...data })],
        deletes: [],
      });
      await emit();
      await settle();
    };
    await pull({});
    await settle();

    shell.renders = 0;
    await pull({ title: "Renamed" });
    expect(shell.renders).toBe(0);

    // Unassigning it moves a count, so the shell hears it.
    await pull({ title: "Renamed", assigneeMemberId: null });
    expect(shell.renders).toBeGreaterThan(0);
  });
});
