import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appError } from "@rumik/convex-api/convex/lib/errors";

const { acceptInvitation, navigate, previewQuery, signOutMutateAsync, toastError, useSessionMock } =
  vi.hoisted(() => ({
    acceptInvitation: vi.fn(),
    navigate: vi.fn(),
    previewQuery: vi.fn(),
    signOutMutateAsync: vi.fn(),
    toastError: vi.fn(),
    useSessionMock: vi.fn(),
  }));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = previewQuery;
  },
}));
vi.mock("convex/react", () => ({ useMutation: () => acceptInvitation }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useParams: () => ({ token: "tok-123" }),
  }),
  useNavigate: () => navigate,
  Link: ({
    to,
    search,
    children,
    ...rest
  }: {
    to: string;
    search?: Record<string, string>;
    children?: ReactNode;
  }) => {
    const qs = search ? `?${new URLSearchParams(search).toString()}` : "";
    return (
      <a href={`${to}${qs}`} {...rest}>
        {children}
      </a>
    );
  },
}));
vi.mock("@/env/client", () => ({
  env: { VITE_CONVEX_URL: "https://example.convex.cloud" },
}));
vi.mock("@/hooks/use-session", () => ({
  useSession: () => useSessionMock(),
  useSignOut: (_beforeLeaving?: unknown, options?: { stay?: boolean }) => ({
    mutateAsync: () => signOutMutateAsync(options),
  }),
}));
vi.mock("sonner", () => ({ toast: { error: toastError } }));

import { InvitePage } from "../../routes/invite/$token";

const validPreview = {
  workspaceName: "Acme Corp",
  role: "member" as const,
  invitedByName: "Ada Lovelace",
  emailHint: "b***@acme.com",
  expired: false,
};

function renderInvite() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <InvitePage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  acceptInvitation.mockReset();
  navigate.mockReset();
  previewQuery.mockReset();
  previewQuery.mockResolvedValue(validPreview);
  signOutMutateAsync.mockReset();
  signOutMutateAsync.mockResolvedValue(undefined);
  toastError.mockReset();
  useSessionMock.mockReset();
});

describe("InvitePage", () => {
  it("shows the signed-in email and a 'Sign out & switch account' button that stays on the invite route", async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue({
      session: { user: { id: "u1", email: "wrong@personal.dev" } },
      isPending: false,
    });

    renderInvite();

    expect(await screen.findByText("Join Acme Corp")).toBeInTheDocument();
    expect(screen.getByText("wrong@personal.dev")).toBeInTheDocument();
    const switchBtn = screen.getByRole("button", { name: "Sign out & switch account" });
    expect(switchBtn).toBeEnabled();

    await user.click(switchBtn);
    await waitFor(() => expect(signOutMutateAsync).toHaveBeenCalledWith({ stay: true }));
  });

  it("explains the email mismatch clearly when accepting with the wrong account fails", async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue({
      session: { user: { id: "u1", email: "wrong@personal.dev" } },
      isPending: false,
    });
    acceptInvitation.mockRejectedValue(
      appError("FORBIDDEN", "This invitation was issued to another email"),
    );

    renderInvite();

    await user.click(await screen.findByRole("button", { name: "Accept invitation" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/different email/i);
    expect(screen.getByRole("button", { name: "Sign out & switch account" })).toBeEnabled();
  });

  it("shows Sign up and Sign in links targeting /invite/tok-123 when signed out", async () => {
    useSessionMock.mockReturnValue({ session: null, isPending: false });

    renderInvite();

    expect(await screen.findByText("Join Acme Corp")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign up" })).toHaveAttribute(
      "href",
      "/auth/signup?redirect=%2Finvite%2Ftok-123",
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/auth/login?redirect=%2Finvite%2Ftok-123",
    );
  });
});
