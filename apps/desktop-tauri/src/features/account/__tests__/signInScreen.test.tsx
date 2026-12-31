import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceSignInIdentity } from "@rumik/web-ui";
import { ServersContext, type ServersApi } from "@/features/servers/servers-context";
import { openExternalUrl } from "@/lib/open-external-url";
import { SignInScreen } from "../sign-in-screen";
import { fakeTwoStepClient } from "./harness";

vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: vi.fn() }));

const ORIGIN = "https://happy-otter-123.convex.site";

const identity: WorkspaceSignInIdentity = {
  name: "Acme",
  logoUrl: null,
  authMethods: ["password", "google"],
  signup: "open",
};

function baseProps(overrides: Partial<Parameters<typeof SignInScreen>[0]> = {}) {
  return {
    authClient: {
      signIn: { email: vi.fn(async () => ({ data: {}, error: null })) },
      twoFactor: fakeTwoStepClient(),
    },
    webUrl: "https://web.example",
    onSignedIn: vi.fn(),
    identity,
    deploymentOrigin: ORIGIN,
    displayMode: "self-hosted" as const,
    host: "happy-otter-123.convex.site",
    ...overrides,
  };
}

function clientWith(email: Parameters<typeof SignInScreen>[0]["authClient"]["signIn"]["email"]) {
  return { signIn: { email }, twoFactor: fakeTwoStepClient() };
}

function serversApi(overrides: Partial<ServersApi> = {}): ServersApi {
  return {
    profiles: [],
    activeServerId: "acme",
    trustedCloudOrigin: "https://cloud.convex.site",
    preSession: { screen: "signin", hasWorkspace: false },
    sessionStatus: {},
    unsyncedCounts: {},
    openChooser: vi.fn(),
    openJoin: vi.fn(),
    backToPrevious: vi.fn(),
    findJoin: vi.fn(async () => {}),
    continueJoin: vi.fn(),
    selectProfile: vi.fn(),
    copyWorkspaceAddress: vi.fn(async () => {}),
    removeProfile: vi.fn(async () => {}),
    recordWorkspaces: vi.fn(),
    refreshSessionStatus: vi.fn(),
    createCloudWorkspace: vi.fn(),
    goToRumik: vi.fn(),
    inviteCreateAccount: vi.fn(async () => {}),
    inviteGoogleSignIn: vi.fn(async () => {}),
    inviteSignIn: vi.fn(),
    inviteAccept: vi.fn(async () => {}),
    inviteSignOutAndSwitch: vi.fn(async () => {}),
    startGoogleSignIn: vi.fn(async () => "https://accounts.google.com/x"),
    completeSignInFromLink: vi.fn(async () => {}),
    signInSignal: 0,
    googleHandoff: null,
    googleFailure: null,
    clearGoogleFailure: vi.fn(),
    pendingInvite: null,
    clearPendingInvite: vi.fn(),
    reportError: vi.fn(),
    ...overrides,
  };
}

function renderScreen(overrides: Partial<Parameters<typeof SignInScreen>[0]> = {}) {
  const props = baseProps(overrides);
  return { ...render(<SignInScreen {...props} />), props };
}

async function submit(email = "a@x.io", password = "hunter2") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Email"), email);
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

beforeEach(() => {
  vi.mocked(openExternalUrl).mockClear();
});

describe("sign-in screen", () => {
  it("has no axe violations", async () => {
    renderScreen();
    await screen.findAllByRole("heading");
    await expectNoAxeViolations(document.body);
  });

  it("renders the shared Cloud-default copy and signs in with typed credentials", async () => {
    const { props } = renderScreen({
      identity: { ...identity, name: "Rumik Cloud" },
      deploymentOrigin: "https://cloud.convex.site",
      displayMode: "cloud",
      host: "cloud.convex.site",
    });
    expect(screen.getByRole("heading", { name: "Sign in to Rumik" })).toBeInTheDocument();
    expect(screen.getByText("Welcome back.")).toBeInTheDocument();
    expect(screen.queryByText("Use the account you created on the web.")).toBeNull();
    await submit();
    await waitFor(() => expect(props.onSignedIn).toHaveBeenCalled());
    expect(props.authClient.signIn.email).toHaveBeenCalledWith({
      email: "a@x.io",
      password: "hunter2",
    });
  });

  it("shows the selected-workspace identity card and copy", () => {
    renderScreen({ hasWorkspace: true });
    expect(screen.getByRole("heading", { name: "Sign in to Acme" })).toBeInTheDocument();
    expect(screen.getByText("Use your Acme account.")).toBeInTheDocument();
    expect(screen.getByText("Self-hosted")).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
  });

  it("never shows Server, BYOC, Convex or a convex.site host on the Cloud sign-in screen", () => {
    const { container } = renderScreen({
      identity: { ...identity, name: "Rumik Cloud" },
      deploymentOrigin: "https://cloud.convex.site",
      displayMode: "cloud",
      host: "cloud.convex.site",
    });
    expect(container.textContent ?? "").not.toMatch(/server|BYOC|Convex|\.convex\.site/i);
  });

  it("maps INVALID_EMAIL_OR_PASSWORD to a plain sentence", async () => {
    const email = vi.fn(async () => ({
      data: null,
      error: { code: "INVALID_EMAIL_OR_PASSWORD" },
    }));
    renderScreen({ authClient: clientWith(email) });
    await submit();
    expect(await screen.findByText("Wrong email or password.")).toBeInTheDocument();
  });

  it("maps EMAIL_NOT_VERIFIED to a plain sentence", async () => {
    const email = vi.fn(async () => ({ data: null, error: { code: "EMAIL_NOT_VERIFIED" } }));
    renderScreen({ authClient: clientWith(email) });
    await submit();
    expect(
      await screen.findByText("Verify your email first. We sent you a link."),
    ).toBeInTheDocument();
  });

  it("falls back to a generic message and passes through the server message", async () => {
    const generic = clientWith(vi.fn(async () => ({ data: null, error: {} })));
    const first = renderScreen({ authClient: generic });
    await submit();
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    first.unmount();
    const passthrough = clientWith(
      vi.fn(async () => ({
        data: null,
        error: { code: "TOO_MANY", message: "Try again in a minute" },
      })),
    );
    renderScreen({ authClient: passthrough });
    await submit();
    expect(await screen.findByText("Try again in a minute")).toBeInTheDocument();
  });

  it.each([
    [{ status: 429 }, "Too many attempts. Wait a minute and try again."],
    [{ status: 503 }, "The workspace had a problem. Try again in a moment."],
    [
      { message: "Failed to fetch" },
      "Can't reach your workspace. Check your connection and try again.",
    ],
  ])("explains %o in plain words", async (error, sentence) => {
    const email = vi.fn(async () => ({ data: null, error }));
    renderScreen({ authClient: clientWith(email) });
    await submit();
    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });

  it("explains a network failure that makes the client throw instead of returning an error", async () => {
    const email = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    renderScreen({ authClient: clientWith(email) });
    await submit();
    expect(
      await screen.findByText("Can't reach your workspace. Check your connection and try again."),
    ).toBeInTheDocument();
  });

  it("opens the web sign-up page when webUrl is present", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(screen.getByRole("button", { name: "New here? Create an account" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://web.example/auth/signup");
  });

  it("opens the web forgot-password page when webUrl is present", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(screen.getByRole("button", { name: "Forgot?" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://web.example/auth/forgot-password");
  });

  it("shows inline email sign-up when the workspace has no web app", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    const signUp = {
      email: vi.fn(async () => {
        order.push("signUp");
        return { data: {}, error: null };
      }),
    };
    renderScreen({
      webUrl: "",
      authClient: { ...clientWith(vi.fn()), signUp },
      onBeforeSignIn: () => void order.push("allowWrites"),
    });
    await user.click(screen.getByRole("button", { name: "New here? Create an account" }));
    expect(screen.getByRole("heading", { name: "Create an account" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() =>
      expect(signUp.email).toHaveBeenCalledWith({
        name: "Ada Lovelace",
        email: "ada@example.com",
        password: "correct horse",
        callbackURL: "/",
      }),
    );
    expect(order).toEqual(["allowWrites", "signUp"]);
    expect(
      await screen.findByText("Check your email for a verification link."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByRole("heading", { name: "Sign in to Rumik" })).toBeInTheDocument();
  });

  it("shows the inline notice instead of requesting a reset email when the workspace has no web app", async () => {
    const user = userEvent.setup();
    const requestPasswordReset = vi.fn();
    renderScreen({
      webUrl: "",
      authClient: { ...clientWith(vi.fn()), requestPasswordReset } as never,
    });
    await user.click(screen.getByRole("button", { name: "Forgot?" }));
    expect(
      await screen.findByText(
        "This workspace can't reset passwords by email. Ask its admin for help.",
      ),
    ).toBeInTheDocument();
    expect(requestPasswordReset).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Sign in to Rumik" })).toBeInTheDocument();
  });

  it("omits the invite and self-hosted links when no callbacks are given", () => {
    renderScreen();
    expect(screen.queryByRole("button", { name: "Got an invite? Join a workspace" })).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Your team hosts its own Rumik? Sign in to a self-hosted workspace",
      }),
    ).toBeNull();
  });
});

describe("sign-in screen: Continue with Google", () => {
  it("is hidden when the app cannot start a browser sign-in and omits the separator", () => {
    renderScreen({ onGoogleSignIn: undefined });
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByText("or with email")).toBeNull();
  });

  it("unseals writes, clears failures, then starts the browser flow", async () => {
    const calls: string[] = [];
    const servers = serversApi({ clearGoogleFailure: vi.fn(() => calls.push("clear")) });
    const onBeforeSignIn = vi.fn(() => void calls.push("before"));
    const onGoogleSignIn = vi.fn(async () => void calls.push("google"));
    const user = userEvent.setup();
    render(
      <ServersContext.Provider value={servers}>
        <SignInScreen {...baseProps({ onSignedIn: vi.fn(), onBeforeSignIn, onGoogleSignIn })} />
      </ServersContext.Provider>,
    );
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(calls).toEqual(["clear", "before", "google"]);
  });

  it("shows why the browser could not be started", async () => {
    const user = userEvent.setup();
    renderScreen({
      onGoogleSignIn: async () => {
        throw new Error("Google is not enabled on this server");
      },
    });
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google is not enabled on this server",
    );
  });

  it("keeps the email form working next to the Google button", async () => {
    const onSignedIn = vi.fn();
    const user = userEvent.setup();
    renderScreen({ onSignedIn, onGoogleSignIn: async () => {} });
    await user.type(screen.getByLabelText("Email"), "a@x.io");
    await user.type(screen.getByLabelText("Password"), "hunter2");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
  });

  it("shows the provider handoff notice and finishes from a pasted link", async () => {
    const completeSignInFromLink = vi.fn(async () => {});
    const servers = serversApi({
      googleHandoff: {
        profileId: "acme",
        authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=abc",
        browserOpened: true,
      },
      completeSignInFromLink,
    });
    const user = userEvent.setup();
    render(
      <ServersContext.Provider value={servers}>
        <SignInScreen {...baseProps({ onGoogleSignIn: async () => {} })} />
      </ServersContext.Provider>,
    );
    expect(
      await screen.findByText("Finish signing in in your browser, then come back to Rumik."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Wrong browser profile? Paste this link into the right one."),
    ).toBeInTheDocument();
    expect(screen.getByRole("form", { name: "Finish with a pasted link" })).toBeInTheDocument();
    await user.type(
      screen.getByRole("textbox", { name: /Rumik did not open/ }),
      "rumik://auth/callback?profile=acme&state=s&ott=o",
    );
    await user.click(screen.getByRole("button", { name: "Finish sign-in" }));
    expect(completeSignInFromLink).toHaveBeenCalledWith(
      "rumik://auth/callback?profile=acme&state=s&ott=o",
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: /Rumik did not open/ })).toHaveValue(""),
    );
  });

  it("shows a visible fallback when copying the sign-in link fails", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
    const servers = serversApi({
      googleHandoff: {
        profileId: "acme",
        authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=abc",
        browserOpened: true,
      },
    });
    render(
      <ServersContext.Provider value={servers}>
        <SignInScreen {...baseProps({ onGoogleSignIn: async () => {} })} />
      </ServersContext.Provider>,
    );
    await user.click(screen.getByRole("button", { name: "Copy sign-in link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not copy the link. Select it and copy it manually.",
    );
    expect(screen.getByRole("button", { name: "Copy sign-in link" })).toHaveTextContent(
      "Copy failed",
    );
  });

  it("shows the Google failure that belongs to the active workspace", () => {
    const servers = serversApi({
      googleFailure: {
        id: 1,
        profileId: "acme",
        title: "This email already has an account",
        body: "Sign in with that password.",
      },
    });
    render(
      <ServersContext.Provider value={servers}>
        <SignInScreen {...baseProps({ onGoogleSignIn: async () => {} })} />
      </ServersContext.Provider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("This email already has an account");
  });

  it("does not show a failure that belongs to another workspace", () => {
    const servers = serversApi({
      googleFailure: { id: 1, profileId: "other", title: "Wrong workspace", body: "x" },
    });
    render(
      <ServersContext.Provider value={servers}>
        <SignInScreen {...baseProps({ onGoogleSignIn: async () => {} })} />
      </ServersContext.Provider>,
    );
    expect(screen.queryByText("Wrong workspace")).not.toBeInTheDocument();
  });
});

describe("sign-in screen: two-step sign-in", () => {
  const secondStep = () =>
    clientWith(vi.fn(async () => ({ data: { twoFactorRedirect: true }, error: null })));

  async function reachCodeStep(overrides: Partial<Parameters<typeof SignInScreen>[0]> = {}) {
    const authClient = secondStep();
    const onSecondStep = vi.fn();
    const rendered = renderScreen({ authClient, onSecondStep, ...overrides });
    await submit();
    await screen.findByRole("heading", { name: "Two-step sign-in" });
    return { ...rendered, authClient, onSecondStep, user: userEvent.setup() };
  }

  it("asks for the code, and is signed in only after it", async () => {
    const { props, authClient, onSecondStep, user } = await reachCodeStep();
    expect(props.onSignedIn).not.toHaveBeenCalled();
    expect(onSecondStep).toHaveBeenLastCalledWith(true);
    await expectNoAxeViolations(document.body);
    await user.type(screen.getByLabelText("Code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(authClient.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: "123456" });
    await waitFor(() => expect(props.onSignedIn).toHaveBeenCalledTimes(1));
  });

  it("takes a recovery code", async () => {
    const { props, authClient, user } = await reachCodeStep();
    await user.click(screen.getByRole("button", { name: "Use a recovery code" }));
    await user.type(screen.getByLabelText("Recovery code"), "abcde-12345");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(authClient.twoFactor.verifyBackupCode).toHaveBeenCalledWith({ code: "abcde-12345" });
    await waitFor(() => expect(props.onSignedIn).toHaveBeenCalledTimes(1));
  });

  it("goes back to the email form", async () => {
    const { props, onSecondStep, user } = await reachCodeStep();
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(onSecondStep).toHaveBeenLastCalledWith(false);
    expect(props.onSignedIn).not.toHaveBeenCalled();
  });

  it.each([
    ["INVALID_CODE", "That code is not right. Check your authenticator app and try again."],
    ["INVALID_TWO_FACTOR_COOKIE", "This sign-in attempt expired. Sign in again."],
    ["TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", "Too many wrong codes. Sign in again."],
    ["ACCOUNT_TEMPORARILY_LOCKED", "Too many wrong codes. This account is locked for 15 minutes."],
  ])("shows %s", async (code, sentence) => {
    const { props, authClient, user } = await reachCodeStep();
    authClient.twoFactor.verifyTotp.mockResolvedValueOnce({ error: { code } } as never);
    await user.type(screen.getByLabelText("Code"), "000000");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    expect(props.onSignedIn).not.toHaveBeenCalled();
  });

  it("reads the auth client's two-step calls only when a code is sent", async () => {
    const twoFactor = fakeTwoStepClient();
    const read = vi.fn();
    const authClient = {
      signIn: secondStep().signIn,
      get twoFactor() {
        read();
        return twoFactor;
      },
    };
    const user = userEvent.setup();
    const props = baseProps();
    render(<SignInScreen {...props} authClient={authClient} />);
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Two-step sign-in" });

    expect(read).not.toHaveBeenCalled();
  });
});
