import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

const { createInvitation, revokeInvitation, toastSuccess, toastError, online } = vi.hoisted(() => ({
  createInvitation: vi.fn(),
  revokeInvitation: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  online: { reachable: true },
}));

vi.mock("convex/react", () => ({
  useMutation: (fn: unknown) => {
    const name = getFunctionName(fn as never);
    if (name === "invitations:createInvitation") return createInvitation;
    if (name === "invitations:revokeInvitation") return revokeInvitation;
    return vi.fn();
  },
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => {
    if (options.enabled === false) return { data: undefined };
    const name = getFunctionName(options.queryKey[1] as never);
    if (name === "teams:listTeams") {
      return { data: [{ teamId: "t1", key: "CORE", name: "Core", isMember: true }] };
    }
    if (name === "workspaces:getWorkspace") {
      return { data: { me: { memberId: "m1" } } };
    }
    return { data: [] };
  },
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (fn: unknown, args: unknown) => ({ queryKey: ["convexQuery", fn, args] }),
}));
vi.mock("@rumik/sync-react", () => ({
  useWorkspaceDirectory: () => ({ state: "syncing" }),
}));
vi.mock("../directory/directory-support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../directory/directory-support")>()),
  useWorkspaceAgents: () => [],
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => online.reachable }));
vi.mock("@/env/client", () => ({
  env: { VITE_CONVEX_SITE_URL: "https://rumik-cloud.convex.site" },
}));

const TOKEN = "A".repeat(43);

import { MembersSettingsPage } from "../directory/members-settings-page";

beforeEach(() => {
  online.reachable = true;
  createInvitation.mockReset();
  revokeInvitation.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
});

describe("Members Invitations section", () => {
  it("submits with 'Send invite', shows email dispatch feedback, and keeps the copyable invite link", async () => {
    const user = userEvent.setup();
    createInvitation.mockResolvedValue({ invitationId: "inv1", token: TOKEN });

    render(<MembersSettingsPage workspaceId="w1" role="owner" />);

    await user.click(screen.getByRole("button", { name: "Invite people" }));
    await user.type(await screen.findByLabelText("Email"), "teammate@acme.dev");
    await user.click(screen.getByRole("button", { name: "Send invite" }));

    await waitFor(() =>
      expect(createInvitation).toHaveBeenCalledWith({
        workspaceId: "w1",
        email: "teammate@acme.dev",
        role: "member",
        teamIds: [],
      }),
    );

    expect(toastSuccess).toHaveBeenCalledWith(
      expect.stringMatching(/Invitation created for teammate@acme\.dev/i),
    );
    expect(
      screen.getByText(
        /Invitation created for teammate@acme\.dev\. Copy and share this link; Rumik may also email it/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(`https://rumik.dev/join#rumik-cloud/${TOKEN}`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
  });

  it("refuses an invitation offline with a toast and calls no mutation", async () => {
    online.reachable = false;
    const user = userEvent.setup();
    render(<MembersSettingsPage workspaceId="w1" role="owner" />);

    await user.click(screen.getByRole("button", { name: "Invite people" }));
    await user.type(await screen.findByLabelText("Email"), "teammate@acme.dev");
    await user.click(screen.getByRole("button", { name: "Send invite" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("This needs a connection."));
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it("still copies the invite link offline while server mutations stay refused", async () => {
    const user = userEvent.setup();
    createInvitation.mockResolvedValue({ invitationId: "inv1", token: TOKEN });
    const view = render(<MembersSettingsPage workspaceId="w1" role="owner" />);

    await user.click(screen.getByRole("button", { name: "Invite people" }));
    await user.type(await screen.findByLabelText("Email"), "teammate@acme.dev");
    await user.click(screen.getByRole("button", { name: "Send invite" }));
    const link = `https://rumik.dev/join#rumik-cloud/${TOKEN}`;
    const copy = await screen.findByRole("button", { name: "Copy link" });

    online.reachable = false;
    view.rerender(<MembersSettingsPage workspaceId="w1" role="owner" />);
    toastError.mockClear();
    toastSuccess.mockClear();
    createInvitation.mockClear();
    await user.click(copy);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Link copied"));
    expect(await navigator.clipboard.readText()).toBe(link);
    expect(toastError).not.toHaveBeenCalled();

    // A server write in the same offline state is still refused.
    await user.click(screen.getByRole("button", { name: "Invite people" }));
    await user.type(await screen.findByLabelText("Email"), "other@acme.dev");
    await user.click(screen.getByRole("button", { name: "Send invite" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("This needs a connection."));
    expect(createInvitation).not.toHaveBeenCalled();
  });
});
