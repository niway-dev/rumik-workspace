import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { appError } from "@rumik/convex-api/convex/lib/errors";
import type { Locale } from "@rumik/i18n";
import { visibleSettings, type SettingsPageId, type SettingsRole } from "@rumik/web-ui";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTabId } from "@/features/tabs/tabs-storage";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { renderShell, row, seedStore, WORKSPACE_ID } from "../issues/__tests__/harness";

vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: vi.fn() }));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  localStorage.clear();
  vi.stubEnv("VITE_CONVEX_SITE_URL", "https://acme.convex.site");
  vi.stubEnv("VITE_WEB_URL", "https://web.example");
});

/** Ada (m1, the viewer) is in Engineering; nobody is in Operations. */
const rows = (role: SettingsRole, lead: boolean) => [
  row("workspaces", WORKSPACE_ID, "ws", {
    name: "Acme",
    slug: "acme",
    issuePrefix: "RUM",
    timezone: "Europe/Madrid",
    branchNameTemplate: "{type}/{key}-{slug}",
  }),
  row("teams", "t1", "ws", { key: "ENG", name: "Engineering", description: "Ships the product." }),
  row("teams", "t2", "ws", { key: "OPS", name: "Operations" }),
  row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active", role }),
  row("members", "m2", "ws", { displayName: "Grace Hopper", status: "active", role: "member" }),
  row("teamMembers", "tm1", "ws", {
    teamId: "t1",
    memberId: "m1",
    role: lead ? "lead" : "member",
  }),
  row("statuses", "s-todo", "team:t1", { name: "Todo", category: "unstarted", position: 1 }),
  row("labels", "l1", "team:t1", { name: "Bug", color: "#e5484d" }),
  row("projects", "p1", "team:t1", { name: "Onboarding" }),
];

const ANSWERS: [Parameters<typeof getFunctionName>[0], unknown][] = [
  [api.agents.listWorkspaceAgents, []],
  [api.joinRequests.listMyJoinRequests, []],
  [api.joinRequests.listTeamJoinRequests, []],
  [api.invitations.listInvitations, []],
  [api.members.listMembers, []],
  [api.docGrants.listDocGrants, []],
  [api.github.getSetupStatus, { installation: null }],
  [api.github.listRepoLinks, []],
  [api.github.listRules, []],
  [api.github.listAvailableRepos, []],
  [api.statuses.listStatuses, []],
  [api.labels.listLabels, []],
  [api.projects.listProjects, []],
];

const at = (page: SettingsPageId, teamId?: string): DesktopLocation => ({
  kind: "settings",
  page,
  ...(teamId === undefined ? {} : { teamId }),
});

async function open(
  location: DesktopLocation,
  {
    role = "owner",
    lead = false,
    offline = false,
    connected,
    mutation,
    locale,
    answers = {},
    chrome,
    scopes = ["ws", "team:t1", "user:m1"],
  }: {
    role?: SettingsRole;
    lead?: boolean;
    offline?: boolean;
    connected?: boolean;
    mutation?: (...args: unknown[]) => Promise<unknown>;
    locale?: Locale;
    answers?: Record<string, unknown>;
    chrome?: boolean;
    scopes?: string[];
  } = {},
) {
  const store = await seedStore({
    scopes,
    rows: rows(role, lead),
  });
  const known = new Map(ANSWERS.map(([ref, value]) => [getFunctionName(ref), value]));
  const view = await renderShell({
    store,
    landing: { location },
    live: (ref) => {
      const name = getFunctionName(ref as never);
      const answer = name in answers ? answers[name] : known.get(name);
      // An `Error` answer is a refused read.
      if (answer instanceof Error) throw answer;
      return answer;
    },
    ...(offline ? { status: { state: "offline" as const } } : {}),
    ...(connected === undefined ? {} : { connected }),
    ...(mutation === undefined ? {} : { mutation }),
    ...(locale === undefined ? {} : { locale }),
    ...(chrome === undefined ? {} : { chrome }),
  });
  const go = (next: DesktopLocation) =>
    waitFor(() => view.tabs().dispatch({ type: "go", location: next, id: createTabId() }));
  return { ...view, go };
}

const location = (view: Awaited<ReturnType<typeof open>>) => view.tabs().active?.location;
const title = (name: string) => screen.findByRole("heading", { level: 1, name });
const settingRow = (id: string) => document.querySelector(`[data-setting-id="${id}"]`);

describe("every search result opens a real page", () => {
  const visible = (role: SettingsRole) =>
    visibleSettings({
      app: "desktop",
      signedIn: true,
      role,
      teams: [
        { id: "t1", key: "ENG", name: "Engineering", canManage: role !== "member", isMember: true },
        ...(role === "member"
          ? []
          : [{ id: "t2", key: "OPS", name: "Operations", canManage: true, isMember: false }]),
      ],
    });
  const targets = (role: SettingsRole) => {
    const { pages, teams } = visible(role);
    return [
      ...pages.map((page) => ({ page, teamId: undefined as string | undefined })),
      ...teams.flatMap((team) => team.pages.map((page) => ({ page, teamId: team.id }))),
    ];
  };

  it.each(["owner", "member"] as const)("for a %s, on every page and team", async (role) => {
    const view = await open(at("preferences"), { role });
    await title("Preferences");
    for (const { page, teamId } of targets(role)) {
      await view.go(at(page.id, teamId));
      await title(page.title);
      expect(
        screen.queryByText(/That settings page is not available to you/),
        page.id,
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Team not available" })).not.toBeInTheDocument();
    }
  });

  it("draws the row a workspace or team result points at", async () => {
    const view = await open(at("preferences"), {
      lead: true,
      answers: { [getFunctionName(api.github.getSetupStatus)]: { installation: {} } },
    });
    await title("Preferences");
    const drawn = targets("owner").filter(
      ({ page, teamId }) =>
        (teamId === "t1" && page.id.startsWith("team-")) ||
        ["general", "issues", "teams"].includes(page.id),
    );
    for (const { page, teamId } of drawn) {
      await view.go(at(page.id, teamId));
      await title(page.title);
      for (const setting of page.settings) {
        await waitFor(() =>
          expect(settingRow(setting.id), `${page.id} · ${setting.id}`).not.toBeNull(),
        );
      }
    }
  });
});

describe("who can change a team and the workspace", () => {
  it("shows a member the values, with no way to change them", async () => {
    const view = await open(at("team-general", "t1"), { role: "member" });
    await title("General");
    expect(screen.getByText("Ships the product.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    await view.go(at("general"));
    expect(await screen.findByText("Europe/Madrid")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    await view.go(at("team-statuses", "t1"));
    expect(await screen.findByText("Todo")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New status" })).not.toBeInTheDocument();

    await view.go(at("teams"));
    expect(await screen.findByRole("link", { name: "Engineering" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Operations/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New team" })).not.toBeInTheDocument();
  });

  it("lets a lead rename their team, not the workspace", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    const view = await open(at("team-general", "t1"), { role: "member", lead: true, mutation });
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Platform{Enter}");
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.teams.updateTeam, {
        workspaceId: WORKSPACE_ID,
        teamId: "t1",
        name: "Platform",
      }),
    );

    await view.go(at("general"));
    await title("General");
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
  });

  it("lets an admin rename the workspace, and add a team", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    const view = await open(at("general"), { role: "admin", mutation });
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Acme Labs{Enter}");
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.workspaces.updateWorkspace, {
        workspaceId: WORKSPACE_ID,
        name: "Acme Labs",
      }),
    );

    await view.go(at("teams"));
    await user.click(await screen.findByRole("button", { name: "New team" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByRole("textbox", { name: "Name" }), "Design");
    const key = dialog.getByRole("textbox", { name: /^Key/ });
    await user.clear(key);
    await user.type(key, "DES{Enter}");
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.teams.createTeam, {
        workspaceId: WORKSPACE_ID,
        name: "Design",
        key: "DES",
      }),
    );
  });

  it("gives an admin outside a team no way to add its projects", async () => {
    await open(at("team-projects", "t2"), {
      role: "admin",
      answers: {
        [getFunctionName(api.projects.listProjects)]: [
          { id: "p2", name: "Rotation", scopeKey: "team:t2" },
          { id: "p3", name: "Elsewhere", scopeKey: "team:t1" },
        ],
      },
    });
    expect(await screen.findByText("Rotation")).toBeInTheDocument();
    expect(screen.queryByText("Elsewhere")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New project" })).not.toBeInTheDocument();
  });
});

describe("offline", () => {
  it("reads synced values, and refuses a write with the reason", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    const view = await open(at("team-statuses", "t1"), { offline: true, mutation });
    expect(await screen.findByText("Todo")).toBeInTheDocument();

    await view.go(at("team-general", "t1"));
    const name = await screen.findByRole("textbox", { name: "Name" });
    expect(name).toHaveValue("Engineering");
    await user.clear(name);
    await user.type(name, "Platform{Enter}");
    expect(
      await screen.findByText("You’re offline. Reconnect to change this."),
    ).toBeInTheDocument();
    expect(mutation).not.toHaveBeenCalled();
  });

  it("says a never synced team's sprints need a connection", async () => {
    await open(at("team-sprints", "t1"), { offline: true, scopes: ["ws", "user:m1"] });
    expect(await screen.findByText(/connection/i)).toBeInTheDocument();
  });

  it("asks an admin outside the team to join it to see its sprints", async () => {
    await open(at("team-sprints", "t2"));
    expect(await screen.findByText("Join Operations to see its sprints.")).toBeInTheDocument();
    expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument();
  });

  it.each([
    ["team-github", "t1"],
    ["team-statuses", "t2"],
    ["team-labels", "t2"],
    ["team-projects", "t2"],
  ] as const)("says what is not on this computer (%s of %s)", async (page, teamId) => {
    await open(at(page, teamId), { offline: true });
    expect(await screen.findByText(/connection/i)).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });
});

describe("what the server refuses", () => {
  it("is said above the page", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw appError("VALIDATION", "That name is too long.", { field: "name" });
    });
    await open(at("team-statuses", "t1"), { mutation });
    await user.click(await screen.findByRole("button", { name: "New status" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByRole("textbox", { name: "Name" }), "Review{Enter}");
    expect((await screen.findAllByRole("alert"))[0]).toHaveTextContent("That name can’t be used");
  });

  it("is said inside the open dialog, and gone once the dialog is cancelled", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw appError("VALIDATION", "That name is too long.", { field: "name" });
    });
    await open(at("team-statuses", "t1"), { mutation });
    await user.click(await screen.findByRole("button", { name: "New status" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByRole("textbox", { name: "Name" }), "Review{Enter}");
    expect(await dialog.findByRole("alert")).toHaveTextContent("That name can’t be used");

    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not call failed join requests an empty list", async () => {
    const failing = new Error("boom");
    await open(at("team-members", "t1"), {
      answers: { [getFunctionName(api.joinRequests.listTeamJoinRequests)]: failing },
    });
    await title("Members");
    expect(screen.queryByText("No pending requests.")).not.toBeInTheDocument();
    expect(screen.getByText(/could not|couldn.t/i)).toBeInTheDocument();
  });

  it("is said under the field that was saved", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw appError("CONFLICT", "That key is taken.", { field: "key" });
    });
    await open(at("team-general", "t1"), { mutation });
    const key = await screen.findByRole("textbox", { name: "Key" });
    await user.clear(key);
    await user.type(key, "OPS{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Another team already uses that key.",
    );
    expect(key).toHaveValue("OPS");
  });
});

describe("a team the viewer no longer has", () => {
  it("says so while its page is open, with the way back", async () => {
    const user = userEvent.setup();
    const view = await open(at("team-general", "t1"), { role: "member" });
    await screen.findByText("Ships the product.");

    await view.store.applyBatch({ upserts: [], deletes: [{ table: "teamMembers", id: "tm1" }] });
    await view.refresh();

    expect(await screen.findByRole("heading", { name: "Team not available" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to Teams" }));
    expect(location(view)).toEqual(at("teams"));
  });

  it("says the same for an archived team", async () => {
    const view = await open(at("team-statuses", "t1"));
    await screen.findByText("Todo");

    await view.store.applyBatch({
      upserts: [row("teams", "t1", "ws", { key: "ENG", name: "Engineering", archivedAt: 5 })],
      deletes: [],
    });
    await view.refresh();

    expect(await screen.findByRole("heading", { name: "Team not available" })).toBeInTheDocument();
  });
});

describe("the ways into these pages", () => {
  it("opens a team's sprints zone and overview from its pages", async () => {
    const user = userEvent.setup();
    const view = await open(at("team-sprints", "t1"));
    await user.click(await screen.findByRole("button", { name: "Change time zone" }));
    expect(location(view)).toEqual(at("team-general", "t1"));
    await user.click(await screen.findByRole("button", { name: "Open Team overview" }));
    expect(location(view)).toEqual({ kind: "team", teamId: "t1" });
  });

  it("sends an admin without the GitHub App to Integrations", async () => {
    const user = userEvent.setup();
    const view = await open(at("team-github", "t1"), { role: "admin" });
    await user.click(await screen.findByRole("button", { name: "Open Integrations" }));
    expect(location(view)).toEqual(at("integrations"));
  });
});

describe("in Spanish", () => {
  it("names the pages and their rows", async () => {
    const view = await open(at("team-general", "t1"), { locale: "es" });
    expect(await screen.findByRole("textbox", { name: "Nombre" })).toHaveValue("Engineering");

    await view.go(at("teams"));
    expect(await screen.findByRole("button", { name: "Nuevo equipo" })).toBeInTheDocument();

    await view.go(at("team-statuses", "t1"));
    expect(await screen.findByRole("button", { name: "Nuevo estado" })).toBeInTheDocument();

    await view.go(at("team-general", "gone"));
    expect(
      await screen.findByRole("heading", { name: "Equipo no disponible" }),
    ).toBeInTheDocument();
  });
});
