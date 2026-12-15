import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CheckEmail,
  formatCountdown,
  RESEND_COOLDOWN_S,
  webmailFor,
} from "@/components/auth/check-email";
import { buildResetRedirectUrl, ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { isUnverifiedEmailError } from "@/components/sign-in-form";
import { parseResetPasswordSearch } from "@/lib/auth/reset-search";

const mocks = vi.hoisted(() => ({
  sendVerificationEmail: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/auth/auth-client", () => ({
  authClient: {
    sendVerificationEmail: mocks.sendVerificationEmail,
    requestPasswordReset: mocks.requestPasswordReset,
    resetPassword: mocks.resetPassword,
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: { children?: React.ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ invalidate: vi.fn() }),
}));

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  mocks.sendVerificationEmail.mockReset();
  mocks.requestPasswordReset.mockReset();
  mocks.resetPassword.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
});

describe("CheckEmail helpers", () => {
  it("formats countdown seconds and detects Gmail addresses", () => {
    expect(formatCountdown(60)).toBe("1:00");
    expect(formatCountdown(7)).toBe("0:07");
    expect(webmailFor("user@gmail.com")).toBe("https://mail.google.com/");
    expect(webmailFor("user@googlemail.com")).toBe("https://mail.google.com/");
    expect(webmailFor("user@company.dev")).toBeNull();
  });

  it("detects unverified-email sign-in errors", () => {
    expect(isUnverifiedEmailError({ status: 403, code: "EMAIL_NOT_VERIFIED" })).toBe(true);
    expect(isUnverifiedEmailError({ code: "EMAIL_NOT_VERIFIED" })).toBe(true);
    expect(isUnverifiedEmailError({ status: 403, message: "Email not verified" })).toBe(true);
    expect(isUnverifiedEmailError({ message: "Email is not verified" })).toBe(true);
    // A bare 403 (banned, forbidden origin) is not an unverified email.
    expect(isUnverifiedEmailError({ status: 403 })).toBe(false);
    expect(isUnverifiedEmailError({ status: 403, message: "User is banned" })).toBe(false);
    expect(isUnverifiedEmailError({ status: 401, message: "Invalid credentials" })).toBe(false);
  });
});

describe("CheckEmail component", () => {
  it("shows Gmail shortcut, enforces resend cooldown, and calls sendVerificationEmail once elapsed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mocks.sendVerificationEmail.mockResolvedValue({ data: { status: true } });
    const onChangeEmail = vi.fn();

    render(
      <CheckEmail email="ada@gmail.com" redirect="/invite/tok-1" onChangeEmail={onChangeEmail} />,
    );

    expect(screen.getByRole("link", { name: /open gmail/i })).toHaveAttribute(
      "href",
      "https://mail.google.com/",
    );
    const resendButton = screen.getByRole("button", { name: /resend link in/i });
    expect(resendButton).toBeDisabled();

    await act(async () => {
      vi.advanceTimersByTime((RESEND_COOLDOWN_S + 1) * 1000);
    });

    const activeResend = screen.getByRole("button", { name: /resend verification email/i });
    expect(activeResend).not.toBeDisabled();
    await user.click(activeResend);

    expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
      email: "ada@gmail.com",
      callbackURL: "/invite/tok-1",
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Verification email sent");

    await user.click(screen.getByRole("button", { name: /use a different email/i }));
    expect(onChangeEmail).toHaveBeenCalledOnce();
  });
});

describe("ForgotPasswordForm", () => {
  it("builds safe reset redirect URLs", () => {
    expect(buildResetRedirectUrl("https://rumik.dev/")).toBe(
      "https://rumik.dev/auth/reset-password",
    );
    expect(buildResetRedirectUrl("https://rumik.dev", "/w/acme")).toBe(
      "https://rumik.dev/auth/reset-password?redirect=%2Fw%2Facme",
    );
    expect(buildResetRedirectUrl("https://rumik.dev", "https://evil.example")).toBe(
      "https://rumik.dev/auth/reset-password",
    );
  });

  it("calls requestPasswordReset and shows enumeration-safe confirmation", async () => {
    const user = userEvent.setup();
    mocks.requestPasswordReset.mockResolvedValue({ data: { status: true } });

    render(<ForgotPasswordForm />);
    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.click(screen.getByRole("button", { name: /send reset link/i }));

    expect(mocks.requestPasswordReset).toHaveBeenCalledWith({
      email: "ada@example.com",
      redirectTo: `${window.location.origin}/auth/reset-password`,
    });
    expect(await screen.findByText(/check your email/i)).toBeInTheDocument();
  });
});

describe("ForgotPasswordForm failures", () => {
  async function submit(user: ReturnType<typeof userEvent.setup>) {
    render(<ForgotPasswordForm />);
    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.click(screen.getByRole("button", { name: /send reset link/i }));
  }

  it.each([
    ["429 rate limit", { error: { status: 429, message: "Too many requests" } }],
    ["400", { error: { status: 400, message: "Invalid email" } }],
    ["500", { error: { status: 500, statusText: "Internal Server Error" } }],
    ["a response without a status", { error: { message: "Failed to fetch" } }],
  ])("shows an error, not the confirmation, on %s", async (_name, response) => {
    const user = userEvent.setup();
    mocks.requestPasswordReset.mockResolvedValue(response);
    await submit(user);
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledOnce());
    expect(screen.queryByText(/check your email/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send reset link/i })).toBeInTheDocument();
  });

  it("shows an error when the request itself rejects (network down)", async () => {
    const user = userEvent.setup();
    mocks.requestPasswordReset.mockRejectedValue(new TypeError("NetworkError"));
    await submit(user);
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("NetworkError"));
    expect(screen.queryByText(/check your email/i)).not.toBeInTheDocument();
  });

  it("uses a rate-limit message for 429", async () => {
    const user = userEvent.setup();
    mocks.requestPasswordReset.mockResolvedValue({ error: { status: 429, message: "x" } });
    await submit(user);
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(expect.stringMatching(/too many attempts/i)),
    );
  });
});

describe("reset link round trip", () => {
  it("keeps ?redirect= next to the token Better Auth appends to redirectTo", () => {
    const redirectTo = buildResetRedirectUrl("https://rumik.dev", "/w/acme?tab=issues");
    // Better Auth: redirectCallback does `new URL(callbackURL); searchParams.set("token", token)`.
    const landed = new URL(redirectTo);
    landed.searchParams.set("token", "tok_123");
    const search = Object.fromEntries(landed.searchParams);
    expect(parseResetPasswordSearch(search)).toEqual({
      token: "tok_123",
      redirect: "/w/acme?tab=issues",
    });
  });

  it("drops an unsafe redirect and blank values, and keeps INVALID_TOKEN", () => {
    expect(
      parseResetPasswordSearch({
        token: "  ",
        error: "INVALID_TOKEN",
        redirect: "https://evil.example",
      }),
    ).toEqual({ error: "INVALID_TOKEN" });
  });
});

describe("ResetPasswordForm", () => {
  it("shows an invalid-link notice when token is missing or error is present", () => {
    render(<ResetPasswordForm onSuccess={vi.fn()} />);
    expect(screen.getByText(/invalid or expired/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /request a new reset link/i })).toHaveAttribute(
      "href",
      "/auth/forgot-password",
    );
  });

  it("submits the new password and token, then invokes onSuccess", async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    mocks.resetPassword.mockResolvedValue({ data: { status: true } });

    render(<ResetPasswordForm token="reset-tok-123" onSuccess={onSuccess} />);
    await user.type(screen.getByLabelText(/^new password$/i), "super-secret-123");
    await user.type(screen.getByLabelText(/confirm new password/i), "super-secret-123");
    await user.click(screen.getByRole("button", { name: /update password/i }));

    expect(mocks.resetPassword).toHaveBeenCalledWith({
      newPassword: "super-secret-123",
      token: "reset-tok-123",
    });
    expect(mocks.toastSuccess).toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledOnce();
  });
});
