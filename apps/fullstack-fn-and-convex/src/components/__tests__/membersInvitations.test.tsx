import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

const { createInvitation, revokeInvitation, toastSuccess, toastError } = vi.hoisted(() => ({
  createInvitation: vi.fn(),
  revokeInvitation: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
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
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    if (name === "teams:listTeams") {
      return { data: [{ teamId: "t1", name: "Core" }] };
    }
    return { data: [] };
  },
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (fn: unknown, args: unknown) => ({ queryKey: ["convexQuery", fn, args] }),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => options,
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

import { Invitations } from "../../routes/_authenticated/w/$slug/settings/members";

beforeEach(() => {
  createInvitation.mockReset();
  revokeInvitation.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
});

describe("Members Invitations section", () => {
  it("submits with 'Send invite', shows email dispatch feedback, and keeps the copyable invite link", async () => {
    const user = userEvent.setup();
    createInvitation.mockResolvedValue({ invitationId: "inv1", token: "tok-xyz" });

    render(<Invitations workspaceId="w1" isOwner />);

    await user.type(screen.getByLabelText("Email"), "teammate@acme.dev");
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
      screen.getByText(/Invitation created for teammate@acme\.dev\. An email is sent/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Invite link")).toHaveValue(
      `${window.location.origin}/invite/tok-xyz`,
    );
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });
});
