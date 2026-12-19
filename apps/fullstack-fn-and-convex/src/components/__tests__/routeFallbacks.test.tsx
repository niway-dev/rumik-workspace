import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appError } from "@rumik/convex-api/convex/lib/errors";

const { invalidate, useQueryMock, signOutMutateAsync, toastError } = vi.hoisted(() => ({
  invalidate: vi.fn(),
  useQueryMock: vi.fn(),
  signOutMutateAsync: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => options,
  Link: ({ children, to, ...rest }: { children?: ReactNode; to?: string }) => (
    <a href={to ?? "/"} {...rest}>
      {children}
    </a>
  ),
  Navigate: ({ to }: { to: string }) => <div data-testid="navigate" data-to={to} />,
  useRouter: () => ({ invalidate }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => useQueryMock(),
}));
vi.mock("@convex-dev/react-query", () => ({
  convexQuery: (fn: unknown, args: unknown) => ({ queryKey: [fn, args] }),
}));
vi.mock("@/hooks/use-session", () => ({
  useSignOut: () => ({ mutateAsync: signOutMutateAsync }),
}));
vi.mock("sonner", () => ({ toast: { error: toastError } }));

import { ErrorFallback, NotFoundFallback } from "../route-fallbacks";
import { WorkspaceRedirect } from "../../routes/index";

beforeEach(() => {
  invalidate.mockReset();
  useQueryMock.mockReset();
  signOutMutateAsync.mockReset();
  signOutMutateAsync.mockResolvedValue(undefined);
  toastError.mockReset();
});

describe("Route fallbacks", () => {
  it("renders a styled 404 fallback with navigation home", () => {
    render(<NotFoundFallback />);

    expect(screen.getByText("404")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
  });

  it("renders a styled error boundary with retry and home navigation", async () => {
    const user = userEvent.setup();
    const reset = vi.fn();

    render(
      <ErrorFallback error={new Error("Cannot read properties of undefined")} reset={reset} />,
    );

    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
    expect(
      screen.getByText("An unexpected error occurred while loading this page."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Cannot read properties/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("maps Convex app errors to friendly copy in ErrorFallback", () => {
    render(<ErrorFallback error={appError("UNAUTHENTICATED", "raw")} reset={vi.fn()} />);

    expect(screen.getByText("Sign in with a verified email to continue.")).toBeInTheDocument();
  });
});

describe("WorkspaceRedirect", () => {
  it("shows a retry and sign-out recovery UI when listMyWorkspaces fails", async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    useQueryMock.mockReturnValue({
      data: undefined,
      isError: true,
      isFetching: false,
      refetch,
    });

    render(<WorkspaceRedirect />);

    expect(
      screen.getByRole("heading", { name: "Could not load your workspaces" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(signOutMutateAsync).toHaveBeenCalledTimes(1));
  });

  it("redirects to onboarding when the user has no workspaces", () => {
    useQueryMock.mockReturnValue({
      data: [],
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    });

    render(<WorkspaceRedirect />);

    expect(screen.getByTestId("navigate")).toHaveAttribute("data-to", "/onboarding");
  });

  it("redirects to the first workspace when workspaces load", () => {
    useQueryMock.mockReturnValue({
      data: [{ workspaceId: "w1", name: "Acme", slug: "acme", role: "owner" }],
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    });

    render(<WorkspaceRedirect />);

    expect(screen.getByTestId("navigate")).toHaveAttribute("data-to", "/w/$slug");
  });
});
