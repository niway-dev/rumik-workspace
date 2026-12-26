import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { appError } from "@rumik/convex-api/convex/lib/errors";
import {
  panelOf,
  railButton,
  renderShell,
  row,
  seedStore,
  teamIssuesEntry,
  WORKSPACE_ID,
} from "../../issues/__tests__/harness";

const external = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: external.open }));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  localStorage.clear();
  external.open.mockClear();
  vi.stubEnv("VITE_CONVEX_SITE_URL", "https://acme-eng.convex.site");
});

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];

/** Ada (m1, the viewer) leads Engineering; Grace (m2) is in it; nobody is in Operations. */
const rows = (viewerRole: "owner" | "admin" | "member") => [
  row("workspaces", WORKSPACE_ID, "ws", {
    name: "Acme",
    slug: "acme",
    issuePrefix: "RUM",
    description: "Where Acme builds.",
  }),
  row("teams", "t1", "ws", { key: "ENG", name: "Engineering", description: "Ships the product." }),
  row("teams", "t2", "ws", { key: "OPS", name: "Operations" }),
  row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active", role: viewerRole }),
  row("members", "m2", "ws", { displayName: "Grace Hopper", status: "active", role: "member" }),
  row("teamMembers", "tm1", "ws", { teamId: "t1", memberId: "m1", role: "lead" }),
  row("teamMembers", "tm2", "ws", { teamId: "t1", memberId: "m2", role: "member" }),
];

const ANSWERS: Record<string, unknown> = {
  [getFunctionName(api.agents.listWorkspaceAgents)]: [],
  [getFunctionName(api.joinRequests.listMyJoinRequests)]: [],
  [getFunctionName(api.invitations.listInvitations)]: [],
  [getFunctionName(api.members.listMembers)]: [
    {
      memberId: "m1",
      displayName: "Ada Lovelace",
      email: "ada@acme.test",
      role: "owner",
      status: "active",
    },
    {
      memberId: "m2",
      displayName: "Grace Hopper",
      email: "grace@acme.test",
      role: "member",
      status: "active",
    },
  ],
  [getFunctionName(api.docGrants.listDocGrants)]: [],
};

async function open(options: {
  role: "owner" | "admin" | "member";
  liveOverride?: (name: string) => unknown;
  mutation?: (...args: unknown[]) => Promise<unknown>;
  status?: { state: "idle" | "offline" };
  locale?: "en" | "es";
}) {
  const store = await seedStore({
    scopes: SCOPES,
    rows: [
      ...rows(options.role),
      row("docs", "d1", "team:t1", { title: "Runbook", number: 1, status: "published", tags: [] }),
    ],
  });
  const answer = (ref: unknown) => {
    const name = getFunctionName(ref as never);
    return options.liveOverride === undefined ? ANSWERS[name] : options.liveOverride(name);
  };
  return renderShell({ store, landing: "home", live: answer, ...options });
}

async function openSettingsPage(name: string) {
  await userEvent.click(await railButton("settings"));
  await userEvent.click(await within(await panelOf("settings")).findByRole("button", { name }));
}

/**
 * A team's entry: its Overview is a row of its General page in Settings, its Issues row is in the
 * Issues panel (where the team's disclosure opens, as the old sidebar's did). For the Overview this
 * returns the button that opens it.
 */
async function teamEntry(team: RegExp, entry: RegExp): Promise<HTMLElement> {
  if (entry.test("Overview")) {
    await userEvent.click(await railButton("settings"));
    const panel = within(await panelOf("settings"));
    await userEvent.click(await panel.findByRole("button", { name: team }));
    // The workspace has a General page too; the team's is listed after it.
    await userEvent.click(panel.getAllByRole("button", { name: "General" }).at(-1)!);
    return screen.getByRole("button", { name: "Open Team overview" });
  }
  await userEvent.click(await railButton("issues"));
  return teamIssuesEntry(await panelOf("issues"), team);
}

async function openWorkspacePage() {
  await openSettingsPage("Teams");
  await userEvent.click(await screen.findByRole("link", { name: "Workspace page" }));
  await screen.findByText("Where Acme builds.");
}

describe("the Workspace page tab", () => {
  it("has no axe violations", async () => {
    await open({ role: "member" });
    await openWorkspacePage();
    await expectNoAxeViolations(document.body);
  });

  it("opens from the Settings panel and reads the replica", async () => {
    const view = await open({ role: "member" });
    await openWorkspacePage();
    expect(view.tabs().active?.location).toEqual({ kind: "workspace" });
    expect(screen.getByText("Where things live")).toBeInTheDocument();
    expect(screen.getByText("Ada Lovelace (you)")).toBeInTheDocument();
    expect(screen.getByText("Grace Hopper")).toBeInTheDocument();
    // A member can read the page but not change it.
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Members settings" })).not.toBeInTheDocument();
  });

  it("lets an admin join a team they are not in, with the viewer's own member id", async () => {
    const mutation = vi.fn(async () => ({}));
    await open({ role: "admin", mutation });
    await openWorkspacePage();
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.teams.addTeamMember, {
        workspaceId: WORKSPACE_ID,
        teamId: "t2",
        memberId: "m1",
      }),
    );
  });

  it("saves the workspace description for an admin, through updateWorkspace", async () => {
    const mutation = vi.fn(async () => ({}));
    await open({ role: "admin", mutation });
    await openWorkspacePage();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const field = screen.getByRole("textbox");
    await userEvent.clear(field);
    await userEvent.type(field, "A new description");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.workspaces.updateWorkspace, {
        workspaceId: WORKSPACE_ID,
        description: "A new description",
      }),
    );
  });

  it("sends an admin to Settings, where Members lives", async () => {
    const view = await open({ role: "admin" });
    await openWorkspacePage();
    await userEvent.click(screen.getByRole("button", { name: "Members settings" }));
    expect(view.tabs().active?.location).toEqual({ kind: "settings", page: "members" });
  });

  it("opens a team's overview from its card", async () => {
    const view = await open({ role: "member" });
    await openWorkspacePage();
    // The sidebar names the team too; the page's card is the later button.
    await userEvent.click(screen.getAllByRole("button", { name: "Engineering" }).at(-1)!);
    expect(view.tabs().active?.location).toEqual({ kind: "team", teamId: "t1" });
    expect(await screen.findByText("Ships the product.")).toBeInTheDocument();
  });

  it("does not write offline: it says the action needs a connection", async () => {
    const mutation = vi.fn(async () => ({}));
    await open({ role: "admin", mutation, status: { state: "offline" } });
    await openWorkspacePage();
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This needs a connection.");
    expect(mutation).not.toHaveBeenCalled();
    // The rest of the page still renders from the replica.
    expect(screen.getByText("Grace Hopper")).toBeInTheDocument();
  });
});

describe("a team's overview tab", () => {
  it("opens from the team's Overview entry in the sidebar", async () => {
    const view = await open({ role: "member" });
    await userEvent.click(await teamEntry(/Engineering/, /^Overview/));
    expect(view.tabs().active?.location).toEqual({ kind: "team", teamId: "t1" });
    expect(await screen.findByText("Ships the product.")).toBeInTheDocument();
    expect(screen.getByText("Grace Hopper")).toBeInTheDocument();
  });

  it("is not the team's issues: Issues from the overview moves to the issues screen", async () => {
    const view = await open({ role: "member" });
    await userEvent.click(await teamEntry(/Engineering/, /^Overview/));
    expect(view.tabs().active?.location.kind).toBe("team");
    await userEvent.click(await teamEntry(/Engineering/, /^Issues/));
    expect(view.tabs().active?.location).toMatchObject({ kind: "team-issues", teamId: "t1" });
  });

  it("lists the docs the team lends out, asked per doc from listDocGrants", async () => {
    await open({
      role: "member",
      liveOverride: (name) =>
        name === getFunctionName(api.docGrants.listDocGrants)
          ? [{ docId: "d1", granteeTeamId: "t2", role: "view" }]
          : ANSWERS[name],
    });
    await userEvent.click(await teamEntry(/Engineering/, /^Overview/));
    expect(await screen.findByText("Runbook")).toBeInTheDocument();
    expect(screen.queryByText(/needs a connection/)).not.toBeInTheDocument();
  });

  it("counts a failed listDocGrants answer as no grants, not as offline", async () => {
    await open({
      role: "member",
      liveOverride: (name) => {
        if (name === getFunctionName(api.docGrants.listDocGrants)) throw new Error("boom");
        return ANSWERS[name];
      },
    });
    await userEvent.click(await teamEntry(/Engineering/, /^Overview/));
    await screen.findByText("Ships the product.");
    expect(screen.queryByText("What this team shares needs a connection.")).not.toBeInTheDocument();
  });

  it("gives an admin outside the team Join but no link to its issues", async () => {
    // Ada is an admin who is not in Operations (t2): this device holds no warm scope for its
    // issues, so the desktop omits the link the web offers.
    await open({ role: "admin" });
    await openWorkspacePage();
    await userEvent.click(screen.getAllByRole("button", { name: "Operations" }).at(-1)!);
    expect(await screen.findByText("Join to load its work here")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Join" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open its issues" })).not.toBeInTheDocument();
  });

  it("lets a member leave, with their own member id", async () => {
    const mutation = vi.fn(async () => ({}));
    await open({ role: "member", mutation });
    await userEvent.click(await teamEntry(/Engineering/, /^Overview/));
    await userEvent.click(await screen.findByRole("button", { name: "Leave" }));
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.teams.removeTeamMember, {
        workspaceId: WORKSPACE_ID,
        teamId: "t1",
        memberId: "m1",
      }),
    );
  });

  it("opens the team's General page in Settings for a lead", async () => {
    const view = await open({ role: "member" });
    await userEvent.click(await teamEntry(/Engineering/, /^Overview/));
    // The sidebar has a Settings entry too; the page's button is the later one.
    await screen.findByText("Ships the product.");
    await userEvent.click(screen.getAllByRole("button", { name: "Settings" }).at(-1)!);
    expect(view.tabs().active?.location).toEqual({
      kind: "settings",
      page: "team-general",
      teamId: "t1",
    });
    expect(external.open).not.toHaveBeenCalled();
  });
});

describe("Members in Settings", () => {
  const openSettings = async () => {
    await openSettingsPage("Members");
    await screen.findByRole("table", { name: "Members" });
  };

  it("lists the replica's members with the emails the server adds", async () => {
    await open({ role: "owner" });
    await openSettings();
    const table = screen.getByRole("table", { name: "Members" });
    expect(within(table).getByText("Ada Lovelace (you)")).toBeInTheDocument();
    expect(await within(table).findByText("grace@acme.test")).toBeInTheDocument();
  });

  it("refuses an invite offline inside the dialog, without sending it", async () => {
    const mutation = vi.fn(async () => ({ token: "t" }));
    await open({ role: "admin", mutation, status: { state: "offline" } });
    await openSettings();
    await userEvent.click(screen.getByRole("button", { name: "Invite people" }));
    await userEvent.type(await screen.findByLabelText("Email"), "new@acme.test");
    await userEvent.click(screen.getByRole("button", { name: "Send invite" }));
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "This needs a connection.",
    );
    expect(mutation).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Email")).toHaveValue("new@acme.test");
  });

  it("says the invitations need a connection when offline, not that there are none", async () => {
    await open({ role: "admin", status: { state: "offline" } });
    await openSettings();
    expect(screen.getByText("Invitations need a connection to show here.")).toBeInTheDocument();
    expect(screen.queryByText("No pending invitation.")).not.toBeInTheDocument();
  });

  it("shows no English in a Spanish app, in its dialogs and refusals too", async () => {
    const mutation = vi.fn(async () => {
      throw appError("LAST_OWNER", "A workspace needs at least one active owner");
    });
    // One array: a live answer must be the same object until it changes.
    const pending = [
      {
        invitationId: "i1",
        email: "one@acme.test",
        role: "member",
        teams: [{ teamId: "t1", name: "Engineering" }],
        expired: false,
        expiresAt: Date.now() + 6 * 24 * 60 * 60 * 1000,
        invitedBy: "m2",
      },
    ];
    await open({
      role: "owner",
      locale: "es",
      mutation,
      liveOverride: (name) =>
        name === getFunctionName(api.invitations.listInvitations) ? pending : ANSWERS[name],
    });
    await openSettingsPage("Miembros");
    await screen.findByRole("table", { name: "Miembros" });
    const english =
      /\b(Owner|Member|Admin|Active|Teams?:|Expires|Invite|Revoke|Actions|Cancel|Close|Email|Role|Suspend|Remove|Yes|No pending|Action)\b/;
    expect(screen.getByRole("heading", { level: 1, name: "Miembros" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      screen.getByText("2 personas. Los agentes tienen su propia página."),
    ).toBeInTheDocument();
    expect(screen.getByText("Miembro. Equipos: ENG. Vence en 6 días.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(english);

    await userEvent.click(screen.getByRole("button", { name: "Rol de Grace Hopper: Miembro" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Administrador" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "El espacio de trabajo necesita al menos un propietario activo.",
    );

    await userEvent.click(screen.getByRole("button", { name: "Acciones para Grace Hopper" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Suspender" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("¿Suspender a Grace Hopper?");
    expect(confirm).toHaveTextContent("1 invitación sin usar que creó dejará de funcionar.");
    expect(confirm.textContent).not.toMatch(english);
    await userEvent.click(within(confirm).getByRole("button", { name: "Cancelar" }));

    await userEvent.click(screen.getByRole("button", { name: "Invitar personas" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Mostrar qué puede hacer cada rol" }),
    );
    expect(
      within(dialog).getByRole("table", { name: "Qué puede hacer cada rol" }),
    ).toHaveTextContent("Invitar personas al espacio de trabajo");
    expect(within(dialog).getByRole("button", { name: "Cerrar" })).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(english);
  });

  it("shows an ordinary member the list but no Invite", async () => {
    await open({ role: "member" });
    await openSettings();
    expect(screen.queryByRole("button", { name: "Invite people" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Actions for/ })).not.toBeInTheDocument();
  });

  it("changes a role, suspends and removes through the server's mutations with confirmation", async () => {
    const mutation = vi.fn(async () => ({}));
    const pendingInvitations = [
      {
        invitationId: "i1",
        email: "one@acme.test",
        role: "member",
        teams: [],
        expired: false,
        expiresAt: Date.now() + 6 * 24 * 60 * 60 * 1000,
        invitedBy: "m2",
      },
      {
        invitationId: "i2",
        email: "two@acme.test",
        role: "member",
        teams: [],
        expired: false,
        expiresAt: Date.now() + 6 * 24 * 60 * 60 * 1000,
        invitedBy: "m2",
      },
    ];
    await open({
      role: "owner",
      mutation,
      liveOverride: (name) =>
        name === getFunctionName(api.invitations.listInvitations)
          ? pendingInvitations
          : ANSWERS[name],
    });
    await openSettings();
    // Raising a role fires immediately.
    await userEvent.click(screen.getByRole("button", { name: "Role of Grace Hopper: Member" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Admin" }));
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.members.updateMemberRole, {
        workspaceId: WORKSPACE_ID,
        memberId: "m2",
        role: "admin",
      }),
    );

    // Suspend asks for confirmation; Cancel writes nothing.
    await userEvent.click(screen.getByRole("button", { name: "Actions for Grace Hopper" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
    const cancelDialog = await screen.findByRole("alertdialog");
    expect(
      within(cancelDialog).getByText(/2 unused invitations they created will stop working\./),
    ).toBeInTheDocument();
    await userEvent.click(within(cancelDialog).getByRole("button", { name: "Cancel" }));
    expect(mutation).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Actions for Grace Hopper" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Suspend" }),
    );
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.members.suspendMember, {
        workspaceId: WORKSPACE_ID,
        memberId: "m2",
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Actions for Grace Hopper" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
    const removeDialog = await screen.findByRole("alertdialog");
    expect(
      within(removeDialog).getByText(/2 unused invitations they created will stop working\./),
    ).toBeInTheDocument();
    await userEvent.click(within(removeDialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.members.removeMember, {
        workspaceId: WORKSPACE_ID,
        memberId: "m2",
      }),
    );
  });

  it("uses unknown-count copy offline and disables Remove on an owner row", async () => {
    const mutation = vi.fn(async () => ({}));
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...rows("owner"),
        row("members", "m3", "ws", { displayName: "Owen Owner", status: "active", role: "owner" }),
      ],
    });
    renderShell({
      store,
      landing: "home",
      live: (ref) => ANSWERS[getFunctionName(ref as never)],
      mutation,
      status: { state: "offline" },
    });
    await openSettings();

    await userEvent.click(screen.getByRole("button", { name: "Actions for Grace Hopper" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(/Any unused invitations they created will stop working\./),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(mutation).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Actions for Owen Owner" }));
    const removeOwner = await screen.findByRole("menuitem", { name: "Remove from workspace" });
    expect(removeOwner).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Change this owner's role first.")).toBeInTheDocument();
  });

  it("invites by email and shows the v2 link on Rumik's public join page", async () => {
    const token = "A".repeat(43);
    const mutation = vi.fn(async () => ({ token }));
    await open({ role: "owner", mutation });
    await openSettings();
    await userEvent.click(screen.getByRole("button", { name: "Invite people" }));
    await userEvent.type(await screen.findByLabelText("Email"), "new@acme.test");
    await userEvent.click(screen.getByRole("button", { name: "Send invite" }));
    await waitFor(() =>
      expect(mutation).toHaveBeenCalledWith(api.invitations.createInvitation, {
        workspaceId: WORKSPACE_ID,
        email: "new@acme.test",
        role: "member",
        teamIds: [],
      }),
    );
    expect(await screen.findByText(`https://rumik.dev/join#acme-eng/${token}`)).toBeInTheDocument();
  });

  it("keeps the invite dialog open with what was typed when the server refuses", async () => {
    const mutation = vi.fn(async () => {
      throw new Error("Seat limit reached");
    });
    await open({ role: "owner", mutation });
    await openSettings();
    await userEvent.click(screen.getByRole("button", { name: "Invite people" }));
    await userEvent.type(await screen.findByLabelText("Email"), "new@acme.test");
    await userEvent.click(screen.getByRole("button", { name: "Send invite" }));
    // The refusal shows inside the dialog, where the person is looking, not on the page behind it.
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Something went wrong. Try again.",
    );
    expect(screen.getByLabelText("Email")).toHaveValue("new@acme.test");
  });
});
