import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildGoogleCallbackUrls, GoogleAuthButton } from "@/components/auth/google-auth-button";

const mocks = vi.hoisted(() => ({
  signInSocial: vi.fn(),
  toastError: vi.fn(),
  providersQuery: vi.fn(),
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = mocks.providersQuery;
  },
}));

vi.mock("@/env/client", () => ({ env: { VITE_CONVEX_URL: "https://example.convex.cloud" } }));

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

function renderButton(props: { redirect?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <GoogleAuthButton {...props} />
    </QueryClientProvider>,
  );
}

const googleButton = () => screen.findByRole("button", { name: /continue with google/i });

beforeEach(() => {
  mocks.providersQuery.mockResolvedValue({ google: true });
});

afterEach(() => {
  cleanup();
  mocks.signInSocial.mockReset();
  mocks.toastError.mockReset();
  mocks.providersQuery.mockReset();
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

    renderButton({ redirect: "/invite/tok" });
    await user.click(await googleButton());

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

    renderButton();
    const button = await googleButton();
    await user.click(button);

    expect(mocks.toastError).toHaveBeenCalledWith("Provider not found");
    expect(button).not.toBeDisabled();
  });

  it("re-enables the button when the page is restored from the back/forward cache", async () => {
    const user = userEvent.setup();
    // Google's redirect never resolves here: the page is about to be left with `pending` set.
    mocks.signInSocial.mockReturnValue(new Promise(() => undefined));

    renderButton();
    await user.click(await googleButton());
    const pendingButton = screen.getByRole("button", { name: /redirecting to google/i });
    expect(pendingButton).toBeDisabled();

    // A normal pageshow (not from the cache) leaves it alone; a persisted one resets it.
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    });
    expect(screen.getByRole("button", { name: /redirecting to google/i })).toBeDisabled();
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(screen.getByRole("button", { name: /continue with google/i })).not.toBeDisabled();
  });

  it("renders nothing, divider included, when Google is not enabled on the deployment", async () => {
    mocks.providersQuery.mockResolvedValue({ google: false });

    const { container } = renderButton();
    await vi.waitFor(() => expect(mocks.providersQuery).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("button", { name: /continue with google/i })).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it("stays hidden while the check is pending or when it fails", async () => {
    mocks.providersQuery.mockRejectedValue(new Error("offline"));

    const { container } = renderButton();
    expect(container).toBeEmptyDOMElement();
    await vi.waitFor(() => expect(mocks.providersQuery).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the button and the divider when Google is enabled", async () => {
    renderButton();
    expect(await googleButton()).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: /or continue with email/i })).toBeInTheDocument();
  });
});
