import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildGoogleCallbackUrls, GoogleAuthButton } from "@/components/auth/google-auth-button";

const mocks = vi.hoisted(() => ({
  signInSocial: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/auth/auth-client", () => ({
  authClient: {
    signIn: {
      social: mocks.signInSocial,
    },
  },
}));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
  },
}));

afterEach(() => {
  cleanup();
  mocks.signInSocial.mockReset();
  mocks.toastError.mockReset();
});

describe("buildGoogleCallbackUrls", () => {
  it("routes through /auth/callback and preserves safe internal redirects", () => {
    expect(buildGoogleCallbackUrls()).toEqual({
      callbackURL: "/auth/callback",
      errorCallbackURL: "/auth/login",
    });
    expect(buildGoogleCallbackUrls("/invite/abc-123")).toEqual({
      callbackURL: "/auth/callback?redirect=%2Finvite%2Fabc-123",
      errorCallbackURL: "/auth/login?redirect=%2Finvite%2Fabc-123",
    });
  });

  it("drops unsafe external redirect targets", () => {
    expect(buildGoogleCallbackUrls("https://evil.example/steal")).toEqual({
      callbackURL: "/auth/callback",
      errorCallbackURL: "/auth/login",
    });
  });
});

describe("GoogleAuthButton", () => {
  it("starts Better Auth Google OAuth with the callback route", async () => {
    const user = userEvent.setup();
    mocks.signInSocial.mockResolvedValue({ data: { url: "https://accounts.google.com/o/oauth2" } });

    render(<GoogleAuthButton redirect="/invite/tok" />);
    await user.click(screen.getByRole("button", { name: /continue with google/i }));

    expect(mocks.signInSocial).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/auth/callback?redirect=%2Finvite%2Ftok",
      errorCallbackURL: "/auth/login?redirect=%2Finvite%2Ftok",
    });
  });

  it("surfaces a toast error and re-enables the button when social sign-in fails", async () => {
    const user = userEvent.setup();
    mocks.signInSocial.mockResolvedValue({
      error: { message: "Provider not found", statusText: "NOT_FOUND" },
    });

    render(<GoogleAuthButton />);
    const button = screen.getByRole("button", { name: /continue with google/i });
    await user.click(button);

    expect(mocks.toastError).toHaveBeenCalledWith("Provider not found");
    expect(button).not.toBeDisabled();
  });
});
