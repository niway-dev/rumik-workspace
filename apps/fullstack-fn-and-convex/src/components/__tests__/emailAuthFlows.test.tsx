import { act, cleanup, render, screen } from "@testing-library/react";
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
    expect(isUnverifiedEmailError({ status: 403 })).toBe(true);
    expect(isUnverifiedEmailError({ code: "EMAIL_NOT_VERIFIED" })).toBe(true);
    expect(isUnverifiedEmailError({ message: "Email is not verified" })).toBe(true);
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
