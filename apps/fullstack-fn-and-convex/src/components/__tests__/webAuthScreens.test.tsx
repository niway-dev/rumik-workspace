import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  navigate,
  signInEmail,
  signInSocial,
  signUpEmail,
  toastError,
  toastSuccess,
  invalidateQueries,
  routerInvalidate,
  providersQuery,
} = vi.hoisted(() => ({
  navigate: vi.fn(),
  signInEmail: vi.fn(),
  signInSocial: vi.fn(),
  signUpEmail: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  invalidateQueries: vi.fn(),
  routerInvalidate: vi.fn(),
  providersQuery: vi.fn(),
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = providersQuery;
  },
}));
vi.mock("@/lib/auth/auth-client", () => ({
  authClient: {
    signIn: { email: signInEmail, social: signInSocial },
    signUp: { email: signUpEmail },
    sendVerificationEmail: vi.fn(),
  },
}));
vi.mock("@/lib/sync/open-web-replica", () => ({ liftRetiredMarker: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: toastSuccess } }));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return { ...actual, useQueryClient: () => ({ invalidateQueries }) };
});
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => options,
  Link: ({
    children,
    to,
    search,
    ...rest
  }: {
    children?: React.ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => {
    const query = search ? `?${new URLSearchParams(search).toString()}` : "";
    return (
      <a href={`${to}${query}`} {...rest}>
        {children}
      </a>
    );
  },
  useNavigate: () => navigate,
  useRouter: () => ({ invalidate: routerInvalidate }),
}));
vi.mock("@/env/client", () => ({
  env: {
    VITE_CONVEX_URL: "https://cloud-otter-123.convex.cloud",
    VITE_CONVEX_SITE_URL: "https://cloud-otter-123.convex.site",
    VITE_WAITLIST_URL: "https://rumik.dev/waitlist",
  },
}));
vi.mock("@/hooks/use-resend-verification", () => ({
  formatCountdown: (n: number) => String(n),
  useResendVerification: () => ({
    remaining: 60,
    counting: false,
    resending: false,
    resend: vi.fn(),
    resent: false,
  }),
}));

import SignInForm from "@/components/sign-in-form";
import SignUpForm from "@/components/sign-up-form";
import { useCloudIdentity } from "@/components/auth/use-deployment-identity";

const SELF = "https://happy-otter-123.convex.site";
const TOKEN = "A".repeat(43);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const cloudIdentity = {
  name: "Rumik Cloud",
  logoUrl: null,
  mode: "cloud",
  authMethods: ["password", "google"],
  signup: "open",
  webUrl: "https://app.rumik.dev",
};

const selfHostedIdentity = {
  name: "Acme",
  logoUrl: null,
  mode: "self-hosted",
  authMethods: ["password", "google"],
  signup: "invite-only",
};

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function mockFetch(handler: (url: string) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return handler(url);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  navigate.mockReset();
  signInEmail.mockReset();
  signInSocial.mockReset();
  signUpEmail.mockReset();
  toastError.mockReset();
  toastSuccess.mockReset();
  invalidateQueries.mockReset();
  routerInvalidate.mockReset();
  providersQuery.mockReset();
  providersQuery.mockResolvedValue({ google: false, inviteOnly: false });
  mockFetch(() => jsonResponse(cloudIdentity));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SignInForm", () => {
  it("has no axe violations", async () => {
    wrap(<SignInForm redirect="/w/acme" oauthError="account_not_linked" />);
    await screen.findByRole("heading", { name: "Sign in to Rumik" });
    await expectNoAxeViolations(document.body);
  });

  it("renders the shared Cloud sign-in card with no Convex or host copy", async () => {
    wrap(<SignInForm redirect="/w/acme" oauthError="account_not_linked" />);

    expect(await screen.findByRole("heading", { name: "Sign in to Rumik" })).toBeInTheDocument();
    expect(screen.getByText("Welcome back.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/already has an account/i);
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByText("or with email")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Forgot?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New here? Create an account" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Got an invite? Join a workspace" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Your team hosts its own Rumik? Sign in to a self-hosted workspace",
      }),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Convex|\.convex\.site|\bBYOC\b|\bserver\b/i);
  });

  it("signs in with email/password and preserves redirect navigation for account helpers", async () => {
    const user = userEvent.setup();
    signInEmail.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    wrap(<SignInForm redirect="/w/acme" />);

    await user.type(await screen.findByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(signInEmail).toHaveBeenCalledWith(
        { email: "ada@example.com", password: "correct horse" },
        expect.any(Object),
      ),
    );
    const callbacks = signInEmail.mock.calls[0]![1];
    await callbacks.onSuccess({ data: { user: { id: "u1" } } });
    expect(invalidateQueries).toHaveBeenCalled();
    expect(routerInvalidate).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Forgot?" }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/auth/forgot-password",
      search: { redirect: "/w/acme" },
    });
    await user.click(screen.getByRole("button", { name: "New here? Create an account" }));
    expect(navigate).toHaveBeenCalledWith({ to: "/auth/signup", search: { redirect: "/w/acme" } });
    await user.click(screen.getByRole("button", { name: "Got an invite? Join a workspace" }));
    expect(navigate).toHaveBeenCalledWith({ to: "/auth/join" });
  });

  it("hides answer-dependent controls while both identity sources load, then follows invite-only", async () => {
    const providers = deferred<{ google: boolean; inviteOnly: boolean }>();
    const identity = deferred<Response>();
    providersQuery.mockReturnValue(providers.promise);
    mockFetch(() => identity.promise);
    wrap(<SignInForm />);

    expect(await screen.findByRole("heading", { name: "Sign in to Rumik" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New here? Create an account" })).toBeNull();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();

    providers.resolve({ google: true, inviteOnly: true });
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New here? Create an account" })).toBeNull();
  });

  it("starts Google sign-in with the callback route and redirect", async () => {
    const user = userEvent.setup();
    signInSocial.mockResolvedValue({ data: { url: "https://accounts.google.com/o/oauth2" } });
    wrap(<SignInForm redirect="/invite/tok" />);

    const button = await screen.findByRole("button", { name: "Continue with Google" });
    await user.click(button);
    expect(signInSocial).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/auth/callback?redirect=%2Finvite%2Ftok",
      errorCallbackURL: "/auth/login?redirect=%2Finvite%2Ftok",
    });
    // The browser is leaving for Google; the form stays locked until a persisted pageshow.
    expect(button).toBeDisabled();
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(button).not.toBeDisabled();
  });

  it("shows the unverified-email resend control when sign-in refuses an unverified address", async () => {
    const user = userEvent.setup();
    signInEmail.mockImplementation(async (_input, options) => {
      options.onError({
        error: { code: "EMAIL_NOT_VERIFIED", status: 403, message: "Email not verified" },
      });
    });
    wrap(<SignInForm redirect="/w/acme" />);

    await user.type(await screen.findByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("status")).toHaveTextContent(/Email not verified yet/);
    expect(screen.getByRole("button", { name: "Resend verification email" })).toBeInTheDocument();
  });
});

describe("SignUpForm", () => {
  it("keeps the invite-only notice and waitlist link from the deployment identity", async () => {
    mockFetch(() => jsonResponse({ ...cloudIdentity, signup: "invite-only" }));
    const user = userEvent.setup();
    wrap(<SignUpForm redirect="/invite/tok" />);

    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent(/invite-only/i);
    expect(screen.getByRole("link", { name: "Request access" })).toHaveAttribute(
      "href",
      "https://rumik.dev/waitlist",
    );
    expect(screen.getByRole("link", { name: "Sign In" })).toHaveAttribute(
      "href",
      "/auth/login?redirect=%2Finvite%2Ftok",
    );
    expect(screen.queryByText(/Convex|\.convex\.site/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(signInSocial).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/auth/callback?redirect=%2Finvite%2Ftok",
      errorCallbackURL: "/auth/login?redirect=%2Finvite%2Ftok",
    });
  });

  it("waits for the identity answer before showing invite-only, Google or enabling sign-up", async () => {
    const providers = deferred<{ google: boolean; inviteOnly: boolean }>();
    const identity = deferred<Response>();
    providersQuery.mockReturnValue(providers.promise);
    mockFetch(() => identity.promise);
    wrap(<SignUpForm />);

    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create account" })).toBeDisabled();

    providers.resolve({ google: true, inviteOnly: true });
    expect(await screen.findByRole("status")).toHaveTextContent(/invite-only/i);
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).not.toBeDisabled();
  });

  it("keeps email/password sign-up working when both identity sources fail", async () => {
    const user = userEvent.setup();
    providersQuery.mockRejectedValue(new Error("providers unavailable"));
    mockFetch(() => Promise.reject(new Error("network unavailable")));
    signUpEmail.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SignUpForm redirect="/invite/tok" />
      </QueryClientProvider>,
    );

    await vi.waitFor(
      () => expect(screen.getByRole("button", { name: "Create account" })).not.toBeDisabled(),
      { timeout: 500 },
    );
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();

    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(signUpEmail).toHaveBeenCalled());
  });

  it("creates an account with the redirect and shows the verification email step", async () => {
    const user = userEvent.setup();
    signUpEmail.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    wrap(<SignUpForm redirect="/invite/tok" />);

    await user.type(await screen.findByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(signUpEmail).toHaveBeenCalledWith(
      {
        name: "Ada Lovelace",
        email: "ada@example.com",
        password: "correct horse",
        callbackURL: "/invite/tok",
      },
      expect.any(Object),
    );
    const callbacks = signUpEmail.mock.calls[0]![1];
    await callbacks.onSuccess();
    expect(await screen.findByText(/Verify your email to continue/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Check your email" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sign In" })).toBeNull();
  });
});

describe("useCloudIdentity fallback", () => {
  it("uses the auth-provider probe when rumik.json is missing on an older server", async () => {
    mockFetch(() => new Response("not found", { status: 404 }));
    providersQuery.mockResolvedValue({ google: true, inviteOnly: true });

    function Probe() {
      const { identity, displayMode, isFallback } = useCloudIdentity();
      return (
        <p>
          {identity.name}|{displayMode}|{String(isFallback)}|{identity.authMethods.join(",")}|
          {identity.signup}
        </p>
      );
    }
    wrap(<Probe />);
    expect(
      await screen.findByText(`Rumik|cloud|true|password,google|invite-only`),
    ).toBeInTheDocument();
  });

  it("computes the resolved display mode from the build's Cloud origin", async () => {
    mockFetch(() => jsonResponse({ ...cloudIdentity, mode: "cloud" }));
    const view = wrap(<CloudModeProbe />);
    expect(await view.findByText("cloud|cloud-otter-123.convex.site")).toBeInTheDocument();
  });
});

function CloudModeProbe() {
  const { displayMode, host } = useCloudIdentity();
  return (
    <p>
      {displayMode}|{host}
    </p>
  );
}

describe("auth/join route", () => {
  it("routes a Cloud invite link to /invite/$token", async () => {
    mockFetch(() => jsonResponse(cloudIdentity));
    const { JoinPage } = await import("../../routes/auth/join");
    const user = userEvent.setup();
    wrap(<JoinPage />);
    await user.type(
      await screen.findByLabelText("Invite link or workspace address"),
      `https://rumik.dev/join#cloud-otter-123/${TOKEN}`,
    );
    await user.click(screen.getByRole("button", { name: "Find" }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/invite/$token",
        params: { token: TOKEN },
        replace: true,
      }),
    );
  });

  it("never trusts a self-hosted origin that claims cloud when a Cloud origin is configured", async () => {
    mockFetch(() =>
      jsonResponse({
        ...selfHostedIdentity,
        mode: "cloud",
        name: "Rumik Cloud",
        webUrl: "https://evil.example",
      }),
    );
    const { JoinPage } = await import("../../routes/auth/join");
    const user = userEvent.setup();
    wrap(<JoinPage />);
    await user.type(
      await screen.findByLabelText("Invite link or workspace address"),
      `https://rumik.dev/join#happy-otter-123/${TOKEN}`,
    );
    await user.click(screen.getByRole("button", { name: "Find" }));

    expect(await screen.findByText("Self-hosted")).toBeInTheDocument();
    expect(screen.queryByText("Cloud", { exact: true })).toBeNull();
    expect(screen.queryByText("Hosted by Rumik")).toBeNull();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Continue to Rumik Cloud in browser" }),
    ).toHaveAttribute("href", `https://evil.example/invite/${TOKEN}`);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("shows a self-hosted web identity with both hosts and never navigates by itself", async () => {
    mockFetch(() => jsonResponse({ ...selfHostedIdentity, webUrl: "https://acme.example" }));
    const { JoinPage } = await import("../../routes/auth/join");
    const user = userEvent.setup();
    wrap(<JoinPage />);
    await user.type(
      await screen.findByLabelText("Invite link or workspace address"),
      `https://rumik.dev/join#happy-otter-123/${TOKEN}`,
    );
    await user.click(screen.getByRole("button", { name: "Find" }));

    expect(await screen.findByText("Self-hosted")).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(screen.getByText("acme.example")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Continue to Acme in browser" })).toHaveAttribute(
      "href",
      `https://acme.example/invite/${TOKEN}`,
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it("shows desktop-only links for a deployment without a web app", async () => {
    mockFetch(() => jsonResponse(selfHostedIdentity));
    const { JoinPage } = await import("../../routes/auth/join");
    const user = userEvent.setup();
    wrap(<JoinPage />);
    await user.type(
      await screen.findByLabelText("Invite link or workspace address"),
      `https://rumik.dev/join#happy-otter-123/${TOKEN}`,
    );
    await user.click(screen.getByRole("button", { name: "Find" }));

    const desktop = await screen.findByRole("link", { name: "Open in Rumik Desktop" });
    expect(desktop).toHaveAttribute(
      "href",
      `rumik://join?server=${encodeURIComponent(SELF)}&token=${TOKEN}`,
    );
    expect(screen.getByRole("link", { name: "Download Rumik" })).toHaveAttribute(
      "href",
      "https://github.com/niway-dev/rumik-workspace/releases",
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it("shows the exact non-Rumik alert and keeps the typed input", async () => {
    mockFetch(() => new Response("<html></html>", { status: 200 }));
    const { JoinPage } = await import("../../routes/auth/join");
    const user = userEvent.setup();
    wrap(<JoinPage />);
    const input = await screen.findByLabelText("Invite link or workspace address");
    await user.type(input, "https://not-a-rumik.example");
    await user.click(screen.getByRole("button", { name: "Find" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired.",
    );
    expect(input).toHaveValue("https://not-a-rumik.example");
    expect(navigate).not.toHaveBeenCalled();
  });
});
