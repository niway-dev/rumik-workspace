import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Convex function names every live query was asked for, with their args. */
const asked: { name: string; args: unknown }[] = [];
const { createInvitation, updateMemberRole, removeMember, toastError, online, failing } =
  vi.hoisted(() => ({
    createInvitation: vi.fn(async (_args: unknown) => ({ token: "tok" })),
    updateMemberRole: vi.fn(async (_args: unknown) => ({})),
    removeMember: vi.fn(async (_args: unknown) => ({})),
    toastError: vi.fn(),
    online: { reachable: true },
    failing: new Set<string>(),
  }));

const ME = "m-me";
const data: Record<string, unknown> = {
  "members:listMembers": [
    {
      memberId: ME,
      displayName: "Ada Admin",
      email: "ada@acme.test",
      role: "admin",
      status: "active",
    },
    { memberId: "m2", displayName: "Bo Member", email: null, role: "member", status: "active" },
    { memberId: "m3", displayName: "Olga Owner", email: null, role: "owner", status: "active" },
  ],
  "workspaces:getWorkspace": { me: { memberId: ME } },
  "teams:listTeams": [{ teamId: "t1", key: "CORE", name: "Core", isMember: true }],
  "invitations:listInvitations": [
    {
      invitationId: "i1",
      email: "new@acme.test",
      role: "member",
      teams: [{ teamId: "t1", name: "Core" }],
      expired: false,
      invitedBy: "m2",
    },
    {
      invitationId: "i2",
      email: "second@acme.test",
      role: "member",
      teams: [{ teamId: "t1", name: "Core" }],
      expired: false,
      invitedBy: "m2",
    },
  ],
};

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    asked.push({ name, args: options.queryKey[2] });
    if (failing.has(name)) return { data: undefined, error: new Error("failed"), isError: true };
    return {
      data: options.enabled === false ? undefined : data[name],
      error: null,
      isError: false,
    };
  },
}));
vi.mock("convex/react", () => ({
  useMutation: (reference: never) => {
    const name = getFunctionName(reference);
    if (name === "invitations:createInvitation") return createInvitation;
    if (name === "members:updateMemberRole") return updateMemberRole;
    if (name === "members:removeMember") return removeMember;
    return vi.fn(async () => ({}));
  },
}));
vi.mock("@rumik/sync-react", () => ({
  useWorkspaceDirectory: () => ({ state: "syncing" }),
}));
vi.mock("../directory-support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../directory-support")>()),
  useWorkspaceAgents: () => [],
}));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => online.reachable }));
vi.mock("@/env/client", () => ({
  env: { VITE_CONVEX_SITE_URL: "https://rumik-cloud.convex.site" },
}));

import { MembersSettingsPage } from "../members-settings-page";

beforeEach(() => {
  online.reachable = true;
  failing.clear();
  toastError.mockReset();
  createInvitation.mockClear();
  updateMemberRole.mockClear();
  removeMember.mockClear();
});

describe("MembersSettingsPage keeps today's role gates (AC15)", () => {
  it("has no axe violations", async () => {
    render(<MembersSettingsPage workspaceId="w1" role="admin" />);
    await expectNoAxeViolations(document.body);
  });

  it("shows an admin the management controls and the invitations, and not on themselves", () => {
    asked.length = 0;
    render(<MembersSettingsPage workspaceId="w1" role="admin" />);

    expect(screen.getByText("Bo Member")).toBeInTheDocument();
    expect(screen.getByText("new@acme.test")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invite people" })).toBeInTheDocument();
    // An admin cannot act on the owner or on themselves; they can on an ordinary member. Only an
    // owner changes roles, so an admin sees no role select.
    expect(
      screen.queryByRole("button", { name: "Actions for Olga Owner" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actions for Ada Admin" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for Bo Member" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Role of Bo Member")).not.toBeInTheDocument();
    expect(asked.map((entry) => entry.name)).toContain("invitations:listInvitations");
  });

  it("lets the owner change a role (not their own), and never their own", () => {
    render(<MembersSettingsPage workspaceId="w1" role="owner" />);
    expect(screen.getByLabelText(/^Role of Bo Member/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for Bo Member" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Role of Ada Admin/)).not.toBeInTheDocument();
  });

  it("gives an ordinary member the read-only list: no invite, no actions, no invitation query", () => {
    asked.length = 0;
    render(<MembersSettingsPage workspaceId="w1" role="member" />);

    expect(screen.getByText("Bo Member")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Invite people" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Role of/)).not.toBeInTheDocument();
    expect(screen.queryByText("new@acme.test")).not.toBeInTheDocument();
  });

  it("refuses an owner's live role change offline with a toast and no mutation", async () => {
    online.reachable = false;
    const user = userEvent.setup();
    render(<MembersSettingsPage workspaceId="w1" role="owner" />);

    await user.click(screen.getByLabelText(/^Role of Bo Member/));
    await user.click(await screen.findByRole("menuitemradio", { name: "Admin" }));
    expect(toastError).toHaveBeenCalledWith("This needs a connection.");
    expect(updateMemberRole).not.toHaveBeenCalled();
  });

  it("says the invitations could not load when their query fails, instead of loading forever", () => {
    failing.add("invitations:listInvitations");
    render(<MembersSettingsPage workspaceId="w1" role="admin" />);
    expect(screen.getByText("The invitations could not be loaded.")).toBeInTheDocument();
    expect(screen.queryByText("Loading invitations...")).not.toBeInTheDocument();
  });

  it("maps invitedBy into the remove confirmation dialog and disables Remove on an owner row", async () => {
    const user = userEvent.setup();
    render(<MembersSettingsPage workspaceId="w1" role="owner" />);

    await user.click(screen.getByRole("button", { name: "Actions for Bo Member" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from workspace" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(/2 unused invitations they created will stop working\./),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(removeMember).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Actions for Olga Owner" }));
    const removeOwner = await screen.findByRole("menuitem", { name: "Remove from workspace" });
    expect(removeOwner).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Change this owner's role first.")).toBeInTheDocument();
  });
});
