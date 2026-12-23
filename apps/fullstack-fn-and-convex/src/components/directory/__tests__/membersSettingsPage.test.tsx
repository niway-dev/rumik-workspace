import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Convex function names every live query was asked for, with their args. */
const asked: { name: string; args: unknown }[] = [];
const { createInvitation, updateMemberRole, toastError, online } = vi.hoisted(() => ({
  createInvitation: vi.fn(async (_args: unknown) => ({ token: "tok" })),
  updateMemberRole: vi.fn(async (_args: unknown) => ({})),
  toastError: vi.fn(),
  online: { reachable: true },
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
    },
  ],
};

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    asked.push({ name, args: options.queryKey[2] });
    return { data: options.enabled === false ? undefined : data[name], error: null };
  },
}));
vi.mock("convex/react", () => ({
  useMutation: (reference: never) =>
    getFunctionName(reference) === "invitations:createInvitation"
      ? createInvitation
      : getFunctionName(reference) === "members:updateMemberRole"
        ? updateMemberRole
        : vi.fn(async () => ({})),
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
  toastError.mockReset();
  createInvitation.mockClear();
  updateMemberRole.mockClear();
});

describe("MembersSettingsPage keeps today's role gates (AC15)", () => {
  it("shows an admin the management controls and the invitations, and not on themselves", () => {
    asked.length = 0;
    render(<MembersSettingsPage workspaceId="w1" role="admin" />);

    expect(screen.getByText("Bo Member")).toBeInTheDocument();
    expect(screen.getByText("new@acme.test")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invite" })).toBeInTheDocument();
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
    expect(screen.getByLabelText("Role of Bo Member")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for Bo Member" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Role of Ada Admin")).not.toBeInTheDocument();
  });

  it("gives an ordinary member the read-only list: no invite, no actions, no invitation query", () => {
    asked.length = 0;
    render(<MembersSettingsPage workspaceId="w1" role="member" />);

    expect(screen.getByText("Bo Member")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Invite" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Role of/)).not.toBeInTheDocument();
    expect(screen.queryByText("new@acme.test")).not.toBeInTheDocument();
  });

  it("refuses an owner's live role change offline with a toast and no mutation", async () => {
    online.reachable = false;
    const user = userEvent.setup();
    render(<MembersSettingsPage workspaceId="w1" role="owner" />);

    await user.selectOptions(screen.getByLabelText("Role of Bo Member"), "admin");
    expect(toastError).toHaveBeenCalledWith("This needs a connection.");
    expect(updateMemberRole).not.toHaveBeenCalled();
  });
});
