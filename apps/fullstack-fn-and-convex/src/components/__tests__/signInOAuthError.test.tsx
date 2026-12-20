import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SignInForm from "@/components/sign-in-form";

vi.mock("@/lib/auth/auth-client", () => ({ authClient: { signIn: { email: vi.fn() } } }));
vi.mock("@/components/auth/google-auth-button", () => ({ GoogleAuthButton: () => null }));
vi.mock("@/hooks/use-session", () => ({ sessionKeys: { all: ["session"] } }));
vi.mock("@/hooks/use-resend-verification", () => ({
  formatCountdown: (n: number) => String(n),
  useResendVerification: () => ({
    remaining: 0,
    counting: false,
    resending: false,
    resend: vi.fn(),
  }),
}));
vi.mock("@/lib/sync/open-web-replica", () => ({ liftRetiredMarker: vi.fn() }));
vi.mock("@/env/client", () => ({ env: { VITE_CONVEX_URL: "https://x.convex.cloud" } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children?: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useRouter: () => ({ invalidate: vi.fn() }),
}));

afterEach(cleanup);

describe("sign-in form after a failed Google sign-in", () => {
  it("explains an account that exists but is not linked to Google", () => {
    render(<SignInForm oauthError="account_not_linked" />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/already has an account/i);
    expect(alert).toHaveTextContent(/forgot password/i);
  });

  it("explains an invite-only refusal after a Google sign-up without an invitation", () => {
    render(<SignInForm oauthError="signup_waitlist_only" />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/invite-only/i);
    expect(alert).toHaveTextContent(/invitation/i);
  });

  it("shows nothing when the page was not reached through a failed Google sign-in", () => {
    render(<SignInForm />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
