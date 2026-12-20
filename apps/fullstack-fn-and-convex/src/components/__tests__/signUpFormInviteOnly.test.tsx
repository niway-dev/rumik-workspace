import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SignUpForm from "@/components/sign-up-form";

const mocks = vi.hoisted(() => ({ providersQuery: vi.fn() }));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = mocks.providersQuery;
  },
}));
vi.mock("@/env/client", () => ({ env: { VITE_CONVEX_URL: "https://x.convex.cloud" } }));
vi.mock("@/lib/auth/auth-client", () => ({
  authClient: { signUp: { email: vi.fn() }, signIn: { social: vi.fn() } },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children?: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useRouter: () => ({ invalidate: vi.fn() }),
}));

function renderForm() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SignUpForm />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.providersQuery.mockReset();
});

describe("SignUpForm on an invite-only deployment", () => {
  it("shows the invite-only notice above the form, which stays usable for invited people", async () => {
    mocks.providersQuery.mockResolvedValue({ google: false, inviteOnly: true });
    renderForm();
    expect(await screen.findByRole("status")).toHaveTextContent(/invite-only/i);
    expect(screen.getByRole("button", { name: /create account/i })).toBeEnabled();
  });

  it("shows no notice on an open deployment", async () => {
    mocks.providersQuery.mockResolvedValue({ google: false, inviteOnly: false });
    renderForm();
    await vi.waitFor(() => expect(mocks.providersQuery).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
  });
});
