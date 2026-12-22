import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appError } from "@rumik/convex-api/convex/lib/errors";

const {
  acceptInvitation,
  invalidate,
  navigate,
  previewQuery,
  providersQuery,
  signInSocial,
  signOutMutateAsync,
  signUpEmail,
  toastError,
  useSessionMock,
} = vi.hoisted(() => ({
  acceptInvitation: vi.fn(),
  invalidate: vi.fn(),
  navigate: vi.fn(),
  previewQuery: vi.fn(),
  providersQuery: vi.fn(),
  signInSocial: vi.fn(),
  signOutMutateAsync: vi.fn(),
  signUpEmail: vi.fn(),
  toastError: vi.fn(),
  useSessionMock: vi.fn(),
}));

vi.mock("convex/browser", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    ConvexHttpClient: class {
      query = (fn: unknown, args: unknown) =>
        getFunctionName(fn as never) === "invitations:previewInvitation"
          ? previewQuery(args)
          : providersQuery(args);
    },
  };
});
vi.mock("convex/react", () => ({ useMutation: () => acceptInvitation }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useParams: () => ({ token: "tok-123" }),
  }),
  useNavigate: () => navigate,
  useRouter: () => ({ invalidate }),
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
  env: {
    VITE_CONVEX_URL: "https://example.convex.cloud",
    VITE_CONVEX_SITE_URL: "https://rumik-cloud.convex.site",
  },
}));
vi.mock("@/lib/auth/auth-client", () => ({
  authClient: {
    signUp: { email: signUpEmail },
    signIn: { social: signInSocial },
  },
}));
vi.mock("@/hooks/use-session", () => ({
  sessionKeys: { all: ["auth"] },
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
  teamNames: ["Engineering"],
};

const identityFetch = () =>
  new Response(
    JSON.stringify({
      name: "Rumik Cloud",
      logoUrl: null,
      mode: "cloud",
      authMethods: ["password", "google"],
      signup: "invite-only",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  acceptInvitation.mockReset();
  invalidate.mockReset();
  navigate.mockReset();
  previewQuery.mockReset();
  previewQuery.mockResolvedValue(validPreview);
  providersQuery.mockReset();
  providersQuery.mockResolvedValue({ google: true, inviteOnly: false });
  signInSocial.mockReset();
  signOutMutateAsync.mockReset();
  signOutMutateAsync.mockResolvedValue(undefined);
  signUpEmail.mockReset();
  toastError.mockReset();
  useSessionMock.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => identityFetch()),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("InvitePage", () => {
  it("shows the signed-in email and a 'Sign out and switch account' button that stays on the invite route", async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue({
      session: { user: { id: "u1", email: "wrong@personal.dev" } },
      isPending: false,
    });

    renderInvite();

    expect(await screen.findByText("Join Acme Corp on Rumik")).toBeInTheDocument();
    expect(screen.getByText(/Signed in as/)).toHaveTextContent("wrong@personal.dev");
    const switchBtn = screen.getByRole("button", { name: "Sign out and switch account" });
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
    expect(screen.getByRole("button", { name: "Sign out and switch account" })).toBeEnabled();
  });

  it("shows the account creation form and the Sign in link targeting /invite/tok-123 when signed out", async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue({ session: null, isPending: false });

    renderInvite();

    expect(
      await screen.findByText("Ada Lovelace invited you as a member of the Engineering team."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByText("or with email")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account and join" })).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Already have an account in Acme Corp? Sign in" }),
    );
    expect(navigate).toHaveBeenCalledWith({
      to: "/auth/login",
      search: { redirect: "/invite/tok-123" },
    });
  });

  it("hides Google until an identity source answers", async () => {
    const providers = deferred<{ google: boolean; inviteOnly: boolean }>();
    providersQuery.mockReturnValue(providers.promise);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    useSessionMock.mockReturnValue({ session: null, isPending: false });
    renderInvite();

    expect(await screen.findByText("Join Acme Corp on Rumik")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();

    providers.resolve({ google: true, inviteOnly: false });
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
  });

  it("starts Google sign-in with the invite callback URL", async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue({ session: null, isPending: false });
    signInSocial.mockResolvedValue({ data: { url: "https://accounts.google.com/o/oauth2" } });
    renderInvite();

    await user.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(signInSocial).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/auth/callback?redirect=%2Finvite%2Ftok-123",
      errorCallbackURL: "/auth/login?redirect=%2Finvite%2Ftok-123",
    });
  });

  it("shows a sign-up error and unlocks the invite card", async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue({ session: null, isPending: false });
    signUpEmail.mockResolvedValue({
      data: null,
      error: { code: "USER_ALREADY_EXISTS", message: "User already exists" },
    });
    renderInvite();

    await user.type(await screen.findByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    const submit = screen.getByRole("button", { name: "Create account and join" });
    await user.click(submit);

    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(submit).not.toBeDisabled();
  });

  it("creates an account for the invited email and explains the verification email", async () => {
    const user = userEvent.setup();
    useSessionMock.mockReturnValue({ session: null, isPending: false });
    signUpEmail.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });

    renderInvite();

    await user.type(await screen.findByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account and join" }));

    expect(signUpEmail).toHaveBeenCalledWith({
      name: "Ada Lovelace",
      email: "ada@example.com",
      password: "correct horse",
      callbackURL: "/invite/tok-123",
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/check your email/i);
    expect(invalidate).toHaveBeenCalled();
  });

  it("still renders the invitation from the auth-provider fallback when rumik.json fails", async () => {
    useSessionMock.mockReturnValue({ session: null, isPending: false });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 404 })),
    );

    renderInvite();

    expect(
      await screen.findByRole("heading", { name: "Join Acme Corp on Rumik" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
