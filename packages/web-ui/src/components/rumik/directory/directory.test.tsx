import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  MembersSettings,
  RoleCapabilityTable,
  TeamOverviewPage,
  WorkspacePage,
  type CapabilityRowView,
  type MembersSettingsProps,
  type TeamOverviewPageProps,
  type WorkspacePageProps,
} from "../../../index";

const ROLES = [
  { id: "owner", label: "Owner" },
  { id: "member", label: "Member" },
  { id: "agent", label: "Agent" },
];
const ROWS: CapabilityRowView[] = [
  {
    id: "write-in-team",
    action: "Write in a team",
    cells: {
      owner: { can: true, condition: "after joining" },
      member: { can: true, condition: "teams they joined" },
      agent: { can: false },
    },
  },
];
const capabilities = { rows: ROWS, roles: ROLES };

const workspaceProps = (extra: Partial<WorkspacePageProps> = {}): WorkspacePageProps => ({
  workspaceName: "Niway",
  description: "We build things.",
  canEditDescription: true,
  counts: { workspaceDocs: 12, workspaceProjects: 3, teams: 2, privateDrafts: 3, shares: null },
  members: [
    {
      id: "m1",
      displayName: "Cris Sot",
      role: "owner",
      status: "active",
      isYou: true,
      teams: [{ id: "t1", key: "CORE" }],
      agents: [{ id: "a1", name: "scribe", teams: [{ id: "t1", key: "CORE" }] }],
    },
    {
      id: "m2",
      displayName: "Ana Ruiz",
      role: "member",
      status: "suspended",
      isYou: false,
      teams: [],
      agents: [],
    },
  ],
  teams: [
    {
      id: "t1",
      key: "CORE",
      name: "Core",
      leads: [{ id: "m1", displayName: "Cris Sot" }],
      memberCount: 1,
      join: "member",
    },
    { id: "t2", key: "WEB", name: "Web", leads: [], memberCount: 4, join: "can-request" },
    { id: "t3", key: "OPS", name: "Ops", leads: [], memberCount: 2, join: "can-join" },
  ],
  agentsState: "ready",
  capabilities,
  onOpenTeam: vi.fn(),
  onJoinTeam: vi.fn(),
  onRequestToJoin: vi.fn(),
  onSaveDescription: vi.fn(),
  ...extra,
});

describe("RoleCapabilityTable", () => {
  it("draws one row per action and one column per role, with the condition under a yes", () => {
    render(<RoleCapabilityTable rows={ROWS} roles={ROLES} />);
    const table = screen.getByRole("table", { name: "What each role can do" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Action", "Owner", "Member", "Agent"]);
    const row = within(table).getByRole("row", { name: /Write in a team/ });
    expect(within(row).getByText("after joining")).toBeTruthy();
    expect(within(row).getByText("No")).toBeTruthy();
  });

  it("collapses when asked to", async () => {
    render(<RoleCapabilityTable rows={ROWS} roles={ROLES} collapsible defaultOpen={false} />);
    expect(screen.queryByRole("table")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /show what each role can do/i }));
    expect(screen.getByRole("table")).toBeTruthy();
  });
});

describe("WorkspacePage", () => {
  it("draws the four places with the counts the viewer can read, and a connection note for shares", () => {
    render(<WorkspacePage {...workspaceProps()} />);
    expect(screen.getByText("12 docs · 3 projects")).toBeTruthy();
    expect(screen.getByText("2 teams")).toBeTruthy();
    expect(screen.getByText("3 drafts")).toBeTruthy();
    expect(screen.getByText("Needs a connection")).toBeTruthy();
    expect(screen.getByText("Only you. Not even admins.")).toBeTruthy();
  });

  it("nests an agent under its delegator without a role", () => {
    render(<WorkspacePage {...workspaceProps()} />);
    expect(screen.getByText(/↳ agent scribe · active · CORE/)).toBeTruthy();
    expect(screen.getByText("Suspended")).toBeTruthy();
  });

  it("says the agents need a connection when they are unavailable", () => {
    render(<WorkspacePage {...workspaceProps({ agentsState: "unavailable" })} />);
    expect(screen.getByText("Agents need a connection to show here.")).toBeTruthy();
  });

  it("offers Join, Request to join or a member note by the viewer's access", async () => {
    const props = workspaceProps();
    render(<WorkspacePage {...props} />);
    expect(screen.getByText("You're a member")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(props.onJoinTeam).toHaveBeenCalledWith("t3");
    await userEvent.click(screen.getByRole("button", { name: "Request to join" }));
    expect(props.onRequestToJoin).toHaveBeenCalledWith("t2");
  });

  it("shows a pending join request as Requested with a Cancel", async () => {
    const base = workspaceProps();
    const props = {
      ...base,
      onCancelRequest: vi.fn(),
      teams: base.teams.map((team) => (team.id === "t2" ? { ...team, requested: true } : team)),
    };
    render(<WorkspacePage {...props} />);
    expect(screen.getByText("Requested")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Request to join" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onCancelRequest).toHaveBeenCalledWith("t2");
  });

  it("leaves out a join button whose handler the app did not give", () => {
    render(
      <WorkspacePage {...workspaceProps({ onJoinTeam: undefined, onRequestToJoin: undefined })} />,
    );
    expect(screen.queryByRole("button", { name: "Join" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Request to join" })).toBeNull();
  });

  it("shows Edit only to a viewer who can edit, and saves the trimmed text", async () => {
    const props = workspaceProps();
    const { rerender } = render(<WorkspacePage {...props} canEditDescription={false} />);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    rerender(<WorkspacePage {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const box = screen.getByLabelText("Workspace description");
    await userEvent.clear(box);
    await userEvent.type(box, "  New text ");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(props.onSaveDescription).toHaveBeenCalledWith("New text");
  });

  it("renders the description as plain text, never as HTML", () => {
    const { container } = render(
      <WorkspacePage
        {...workspaceProps({ description: "<b>bold</b> **x** <img src=x onerror=alert(1)>" })}
      />,
    );
    expect(screen.getByText(/<b>bold<\/b> \*\*x\*\*/)).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });
});

const teamProps = (extra: Partial<TeamOverviewPageProps> = {}): TeamOverviewPageProps => ({
  team: { id: "t1", key: "CORE", name: "Core", description: "The core team." },
  view: "member",
  viewer: { isLead: false, isAdmin: false },
  leads: [{ id: "m1", displayName: "Cris Sot" }],
  members: [
    { id: "m1", displayName: "Cris Sot", role: "lead", isYou: false },
    { id: "m2", displayName: "Ana Ruiz", role: "member", isYou: true },
  ],
  agentsState: "ready",
  agents: [{ id: "a1", name: "scribe", delegatorName: "Cris Sot" }],
  work: {
    state: "ready",
    openIssues: 7,
    docs: 4,
    sharedIn: [{ grantId: "g1", docId: "d1", title: "Roadmap", fromTeamKey: "WEB", role: "edit" }],
    sharedOut: [{ docId: "d2", title: "Spec", toTeamKey: "OPS", role: "view" }],
  },
  onJoin: vi.fn(),
  onRequestToJoin: vi.fn(),
  onLeave: vi.fn(),
  onOpenSettings: vi.fn(),
  onOpenIssues: vi.fn(),
  onOpenDoc: vi.fn(),
  ...extra,
});

describe("TeamOverviewPage", () => {
  it("shows a member the counts, the shared docs and the agents working here", () => {
    render(<TeamOverviewPage {...teamProps()} />);
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.getByText("Roadmap")).toBeTruthy();
    expect(screen.getByText("from WEB")).toBeTruthy();
    expect(screen.getByText("to OPS")).toBeTruthy();
    expect(screen.getByText("for Cris Sot")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Leave" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
  });

  it("offers Settings to a lead or an admin member", () => {
    render(<TeamOverviewPage {...teamProps({ viewer: { isLead: true, isAdmin: false } })} />);
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  });

  it("offers Settings to an admin who is outside the team", () => {
    render(
      <TeamOverviewPage
        {...teamProps({ view: "admin-outside", viewer: { isLead: false, isAdmin: true } })}
      />,
    );
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  });

  it("says what shared-out docs need a connection when offline", () => {
    const props = teamProps();
    if (props.work.state !== "ready") throw new Error("fixture");
    render(<TeamOverviewPage {...props} work={{ ...props.work, sharedOut: null }} />);
    expect(screen.getByText("What this team shares needs a connection.")).toBeTruthy();
  });

  it("shows a non-member the roster and lead but no counts or titles", async () => {
    const props = teamProps({ view: "non-member", work: { state: "hidden" } });
    render(<TeamOverviewPage {...props} />);
    expect(screen.getByText("Join to see its work")).toBeTruthy();
    expect(screen.getByText("Ana Ruiz (you)")).toBeTruthy();
    expect(screen.queryByText("open issues")).toBeNull();
    expect(screen.queryByText("Roadmap")).toBeNull();
    expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Request to join" }));
    expect(props.onRequestToJoin).toHaveBeenCalled();
  });

  it("shows a non-member's pending request as Requested with a Cancel", async () => {
    const props = {
      ...teamProps({ view: "non-member", work: { state: "hidden" } }),
      requested: true,
      onCancelRequest: vi.fn(),
    };
    render(<TeamOverviewPage {...props} />);
    expect(screen.getByText("Requested")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Request to join" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onCancelRequest).toHaveBeenCalled();
  });

  it("tells an admin outside the team to join, with a link to its issues and no counts", async () => {
    const props = teamProps({
      view: "admin-outside",
      viewer: { isLead: false, isAdmin: true },
      work: { state: "hidden" },
    });
    render(<TeamOverviewPage {...props} />);
    expect(screen.getByText("Join to load its work here")).toBeTruthy();
    expect(screen.queryByText("open issues")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open its issues" }));
    expect(props.onOpenIssues).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(props.onJoin).toHaveBeenCalled();
  });

  it("leaves out Join and Request to join when the app gave no handler", () => {
    const { rerender } = render(
      <TeamOverviewPage
        {...teamProps({
          view: "non-member",
          work: { state: "hidden" },
          onRequestToJoin: undefined,
        })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Request to join" })).toBeNull();
    rerender(
      <TeamOverviewPage
        {...teamProps({ view: "admin-outside", work: { state: "hidden" }, onJoin: undefined })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Join" })).toBeNull();
  });

  it("says the agents need a connection offline", () => {
    render(<TeamOverviewPage {...teamProps({ agentsState: "unavailable", agents: [] })} />);
    expect(screen.getByText("Agents need a connection to show here.")).toBeTruthy();
  });

  it("renders the description as plain text", () => {
    const { container } = render(
      <TeamOverviewPage
        {...teamProps({ team: { id: "t1", key: "CORE", name: "Core", description: "<i>x</i>" } })}
      />,
    );
    expect(screen.getByText("<i>x</i>")).toBeTruthy();
    expect(container.querySelector("i")).toBeNull();
  });
});

const membersProps = (extra: Partial<MembersSettingsProps> = {}): MembersSettingsProps => ({
  viewerId: "m1",
  viewerRole: "owner",
  members: [
    {
      id: "m1",
      displayName: "Cris Sot",
      email: "c@x.dev",
      role: "owner",
      status: "active",
      teams: [],
    },
    {
      id: "m2",
      displayName: "Ana Ruiz",
      role: "admin",
      status: "active",
      teams: [{ id: "t1", key: "CORE" }],
    },
    { id: "m3", displayName: "Lu Mo", role: "member", status: "suspended", teams: [] },
  ],
  invitations: [
    {
      id: "i1",
      email: "new@x.dev",
      role: "member",
      teams: [],
      expired: false,
      invitedBy: "m2",
      link: "https://x/join/1",
      expiresLabel: "expires in 6 days",
    },
    { id: "i2", email: "old@x.dev", role: "member", teams: [], expired: true, invitedBy: "m2" },
  ],
  teamOptions: [{ id: "t1", key: "CORE", name: "Core" }],
  capabilities,
  onInvite: vi.fn(),
  onChangeRole: vi.fn(),
  onSuspend: vi.fn(),
  onReactivate: vi.fn(),
  onRemove: vi.fn(),
  onRevokeInvitation: vi.fn(),
  onCopyLink: vi.fn(),
  ...extra,
});

describe("MembersSettings", () => {
  it("lets only an owner change a role, confirms demotions, and raises roles immediately", async () => {
    const props = membersProps();
    const { rerender } = render(<MembersSettings {...props} />);
    expect(screen.queryByLabelText("Role of Cris Sot")).toBeNull();

    // Raising a role fires immediately without a confirm dialog.
    await userEvent.selectOptions(screen.getByLabelText("Role of Lu Mo"), "admin");
    expect(props.onChangeRole).toHaveBeenCalledWith("m3", "admin");
    expect(screen.queryByRole("alertdialog")).toBeNull();

    // Lowering a role asks for confirmation; Cancel writes nothing.
    await userEvent.selectOptions(screen.getByLabelText("Role of Ana Ruiz"), "member");
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(/1 unused invitation they created will stop working\./),
    ).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(props.onChangeRole).toHaveBeenCalledTimes(1);

    // Confirming calls onChangeRole.
    await userEvent.selectOptions(screen.getByLabelText("Role of Ana Ruiz"), "member");
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Change role" }),
    );
    expect(props.onChangeRole).toHaveBeenCalledWith("m2", "member");

    rerender(<MembersSettings {...props} viewerRole="admin" viewerId="m2" />);
    expect(screen.queryByLabelText("Role of Lu Mo")).toBeNull();
  });

  it("hides the actions on yourself, and on an owner unless the viewer is one", () => {
    render(<MembersSettings {...membersProps({ viewerRole: "admin", viewerId: "m2" })} />);
    expect(screen.queryByRole("button", { name: "Actions for Cris Sot" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Actions for Ana Ruiz" })).toBeNull();
    expect(screen.getByRole("button", { name: "Actions for Lu Mo" })).toBeTruthy();
  });

  it("restores immediately, confirms suspend and remove, and cancels without writing", async () => {
    const props = membersProps();
    render(<MembersSettings {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Lu Mo" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Restore access" }));
    expect(props.onReactivate).toHaveBeenCalledWith("m3");
    expect(screen.queryByRole("alertdialog")).toBeNull();

    // Suspend asks first; Cancel writes nothing.
    await userEvent.click(screen.getByRole("button", { name: "Actions for Ana Ruiz" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
    const suspendDialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(suspendDialog).getByRole("button", { name: "Cancel" }));
    expect(props.onSuspend).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Actions for Ana Ruiz" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Suspend" }),
    );
    expect(props.onSuspend).toHaveBeenCalledWith("m2");

    // Remove asks first; Cancel writes nothing, Confirm calls onRemove.
    await userEvent.click(screen.getByRole("button", { name: "Actions for Ana Ruiz" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
    const removeDialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(removeDialog).getByRole("button", { name: "Cancel" }));
    expect(props.onRemove).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Actions for Ana Ruiz" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    expect(props.onRemove).toHaveBeenCalledWith("m2");
  });

  it("counts unexpired invitations for remove/suspend/demote, omits at 0, and explains when not loaded", async () => {
    const props = membersProps({
      members: [
        { id: "m1", displayName: "Cris Sot", role: "owner", status: "active", teams: [] },
        { id: "m2", displayName: "Ana Ruiz", role: "admin", status: "active", teams: [] },
        { id: "m3", displayName: "Lu Mo", role: "member", status: "active", teams: [] },
        { id: "m4", displayName: "Owen Coe", role: "owner", status: "active", teams: [] },
      ],
      invitations: [
        { id: "i1", email: "a@x.dev", role: "member", teams: [], expired: false, invitedBy: "m2" },
        { id: "i2", email: "b@x.dev", role: "member", teams: [], expired: false, invitedBy: "m2" },
        { id: "i3", email: "c@x.dev", role: "member", teams: [], expired: true, invitedBy: "m2" },
        { id: "i4", email: "d@x.dev", role: "admin", teams: [], expired: false, invitedBy: "m4" },
        { id: "i5", email: "e@x.dev", role: "member", teams: [], expired: false, invitedBy: "m4" },
      ],
    });
    const { rerender } = render(<MembersSettings {...props} />);

    // 2 unexpired invitations by Ana (expired i3 is excluded).
    await userEvent.click(screen.getByRole("button", { name: "Actions for Ana Ruiz" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
    const removeAna = await screen.findByRole("alertdialog");
    expect(
      within(removeAna).getByText(/2 unused invitations they created will stop working\./),
    ).toBeTruthy();
    await userEvent.click(within(removeAna).getByRole("button", { name: "Cancel" }));

    // 0 invitations by Lu Mo: leave the invitation sentence out.
    await userEvent.click(screen.getByRole("button", { name: "Actions for Lu Mo" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
    const removeLu = await screen.findByRole("alertdialog");
    expect(within(removeLu).queryByText(/unused.*invitation/i)).toBeNull();
    await userEvent.click(within(removeLu).getByRole("button", { name: "Cancel" }));

    // Owner -> admin counts only unexpired admin invitations (1 admin, ignoring 1 member).
    await userEvent.selectOptions(screen.getByLabelText("Role of Owen Coe"), "admin");
    const demoteOwen = await screen.findByRole("alertdialog");
    expect(
      within(demoteOwen).getByText(/1 unused admin invitation they created will stop working\./),
    ).toBeTruthy();
    await userEvent.click(within(demoteOwen).getByRole("button", { name: "Cancel" }));

    // When invitations are not loaded (offline), say "Any unused invitations they created will stop working."
    rerender(<MembersSettings {...props} invitations={[]} invitationsState="unavailable" />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Ana Ruiz" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
    const removeOffline = await screen.findByRole("alertdialog");
    expect(
      within(removeOffline).getByText(/Any unused invitations they created will stop working\./),
    ).toBeTruthy();
  });

  it("keeps the confirmation's text and acts once while the dialog animates out", async () => {
    // jsdom has no animations, so the dialog would unmount at once. One that never finishes keeps
    // it on screen, as the exit transition does in a browser.
    const running = { finished: new Promise(() => {}) } as unknown as Animation;
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "getAnimations");
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [running],
    });
    try {
      const props = membersProps();
      render(<MembersSettings {...props} />);
      await userEvent.click(screen.getByRole("button", { name: "Actions for Ana Ruiz" }));
      await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
      const dialog = await screen.findByRole("alertdialog");
      const confirm = within(dialog).getByRole("button", { name: "Remove" });
      fireEvent.click(confirm);
      expect(dialog.isConnected).toBe(true);
      expect(dialog.textContent).toContain("Remove Ana Ruiz from workspace?");
      expect(confirm.textContent).toBe("Remove");
      fireEvent.click(confirm);
      expect(props.onRemove).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Object.defineProperty(Element.prototype, "getAnimations", original);
      else Reflect.deleteProperty(Element.prototype, "getAnimations");
    }
  });

  it("disables Remove on an owner row with an accessible reason while keeping Suspend available", async () => {
    const props = membersProps({
      members: [
        { id: "m1", displayName: "Cris Sot", role: "owner", status: "active", teams: [] },
        { id: "m4", displayName: "Owen Coe", role: "owner", status: "active", teams: [] },
      ],
    });
    render(<MembersSettings {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Owen Coe" }));
    const removeItem = await screen.findByRole("menuitem", { name: "Remove from workspace" });
    expect(removeItem.getAttribute("aria-disabled")).toBe("true");
    const describedBy = removeItem.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(
      "Change this owner's role first.",
    );
    await userEvent.click(removeItem);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(props.onRemove).not.toHaveBeenCalled();

    // Suspend on an owner stays available in one step (via confirm dialog).
    await userEvent.click(screen.getByRole("menuitem", { name: "Suspend" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Suspend" }));
    expect(props.onSuspend).toHaveBeenCalledWith("m4");
  });

  it("gives an ordinary member the list and nothing to manage", () => {
    render(<MembersSettings {...membersProps({ viewerRole: "member", viewerId: "m3" })} />);
    expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
    expect(screen.queryByLabelText(/^Role of/)).toBeNull();
    expect(screen.queryByText("Pending invitations", { exact: false })).toBeNull();
    expect(screen.getByText("Ana Ruiz")).toBeTruthy();
  });

  it("says who is in no team and lights the setting a search points at", () => {
    const { rerender } = render(<MembersSettings {...membersProps({ target: "people" })} />);
    expect(screen.getAllByText("None")).toHaveLength(2);
    expect(document.querySelector('[data-setting-id="people"]')).toHaveAttribute(
      "data-highlighted",
      "true",
    );
    rerender(<MembersSettings {...membersProps({ target: "invitations", targetKey: 2 })} />);
    expect(document.querySelector('[data-setting-id="invitations"]')).toHaveFocus();
  });

  it("takes the app's words", () => {
    render(<MembersSettings {...membersProps({ copy: { invite: "Invite people" } })} />);
    expect(screen.getByRole("button", { name: "Invite people" })).toBeTruthy();
    expect(screen.getByText("3 people. Agents have their own page.")).toBeTruthy();
  });

  it("picks roles from the product's menu, confirming a demotion once the menu is gone", async () => {
    const props = membersProps({ roleMenu: true });
    render(<MembersSettings {...props} />);
    const pick = async (name: RegExp, option: string) => {
      await userEvent.click(screen.getByRole("button", { name }));
      await userEvent.click(await screen.findByRole("menuitemradio", { name: option }));
    };

    await pick(/^Role of Lu Mo:/, "Admin");
    expect(props.onChangeRole).toHaveBeenCalledWith("m3", "admin");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await pick(/^Role of Ana Ruiz:/, "Member");
    const dialog = await screen.findByRole("alertdialog");
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Change role" }));
    expect(props.onChangeRole).toHaveBeenLastCalledWith("m2", "member");
  });

  it("drops a demotion whose row left before its menu closed", async () => {
    const props = membersProps({ roleMenu: true });
    const without = props.members.filter((member) => member.id !== "m2");
    const { rerender } = render(<MembersSettings {...props} />);
    await userEvent.click(screen.getByRole("button", { name: /^Role of Ana Ruiz:/ }));
    const option = await screen.findByRole("menuitemradio", { name: "Member" });

    // jsdom closes a menu at once; a browser takes a transition, and the row can leave during it.
    const element = Element.prototype as { getAnimations?: () => unknown[] };
    element.getAnimations = () => [{ finished: new Promise(() => {}) }];
    fireEvent.click(option);
    rerender(<MembersSettings {...props} members={without} />);
    delete element.getAnimations;
    rerender(<MembersSettings {...props} />);

    // Another row's menu, closed by picking the role that member already has.
    await userEvent.click(screen.getByRole("button", { name: /^Role of Lu Mo:/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Member" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("closes a confirmation whose member has left the list", async () => {
    const props = membersProps();
    const { rerender } = render(<MembersSettings {...props} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Role of Ana Ruiz" }), {
      target: { value: "member" },
    });
    expect(await screen.findByRole("alertdialog")).toBeTruthy();

    const members = props.members.filter((member) => member.id !== "m2");
    rerender(<MembersSettings {...props} members={members} />);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(props.onChangeRole).not.toHaveBeenCalled();
  });

  it("offers the invite role from the same menu, Admin only to an owner", async () => {
    render(
      <MembersSettings
        {...membersProps({ viewerRole: "admin", viewerId: "m2", roleMenu: true })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Role: Member" }));
    expect(await screen.findByRole("menuitemradio", { name: "Member" })).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: "Admin" })).toBeNull();
  });

  it("shows Copy link only for an invitation that has a link, and revokes", async () => {
    const props = membersProps();
    render(<MembersSettings {...props} />);
    expect(screen.getAllByRole("button", { name: "Copy link" })).toHaveLength(1);
    expect(screen.getByText("Expired")).toBeTruthy();
    await userEvent.click(screen.getAllByRole("button", { name: "Revoke" })[1]!);
    expect(props.onRevokeInvitation).toHaveBeenCalledWith("i2");
  });

  it("offers the Admin role in the invite only to an owner and sends the teams chosen", async () => {
    const props = membersProps();
    render(<MembersSettings {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.type(await screen.findByLabelText("Email"), "z@x.dev");
    await userEvent.selectOptions(screen.getByLabelText("Role"), "admin");
    await userEvent.click(screen.getByRole("checkbox", { name: /Core/ }));
    await userEvent.click(screen.getByRole("button", { name: "Send invite" }));
    expect(props.onInvite).toHaveBeenCalledWith({
      email: "z@x.dev",
      role: "admin",
      teamIds: ["t1"],
    });
  });

  it("keeps the invite dialog and what was typed when the invitation fails", async () => {
    const props = membersProps({ onInvite: vi.fn(async () => false) });
    render(<MembersSettings {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.type(await screen.findByLabelText("Email"), "z@x.dev");
    await userEvent.click(screen.getByRole("button", { name: "Send invite" }));
    expect(props.onInvite).toHaveBeenCalled();
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("z@x.dev");
  });

  it("keeps what was typed when the invite is refused, and closes when it succeeds", async () => {
    const onInvite = vi
      .fn()
      .mockRejectedValueOnce(new Error("Seats are full"))
      .mockResolvedValueOnce(undefined);
    render(<MembersSettings {...membersProps({ onInvite })} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.type(await screen.findByLabelText("Email"), "z@x.dev");
    await userEvent.click(screen.getByRole("button", { name: "Send invite" }));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("z@x.dev");
    expect(screen.getByRole("alert").textContent).toBe("Seats are full");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await screen.findByLabelText("Email");
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Send invite" }));
    await vi.waitFor(() => expect(screen.queryByLabelText("Email")).toBeNull());
    expect(onInvite).toHaveBeenCalledTimes(2);
  });

  it("does not offer Admin when the viewer is an admin", async () => {
    render(<MembersSettings {...membersProps({ viewerRole: "admin", viewerId: "m2" })} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(
      within(await screen.findByLabelText("Role")).queryByRole("option", { name: "Admin" }),
    ).toBeNull();
  });

  it("shows the created link with a Copy button and a server refusal as an alert", async () => {
    const props = membersProps({ createdLink: "https://x/join/9", error: "Not allowed" });
    render(<MembersSettings {...props} />);
    expect(screen.getByRole("alert").textContent).toBe("Not allowed");
    await userEvent.click(screen.getAllByRole("button", { name: "Copy link" })[0]!);
    expect(props.onCopyLink).toHaveBeenCalledWith("https://x/join/9");
  });
});

describe("MembersSettings feedback", () => {
  it("says the invitations need a connection instead of listing none", () => {
    render(
      <MembersSettings {...membersProps({ invitations: [], invitationsState: "unavailable" })} />,
    );
    expect(screen.getByText("Invitations need a connection to show here.")).toBeTruthy();
    expect(screen.queryByText("No pending invitation.")).toBeNull();
  });
});
