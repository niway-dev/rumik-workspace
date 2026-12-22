import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DeploymentIdentity } from "@rumik/domain/deployment";
import { WorkspaceSignInCard } from "../workspace-sign-in-card";

const ORIGIN = "https://happy-otter-123.convex.site";

const identity = (overrides: Partial<DeploymentIdentity> = {}): DeploymentIdentity => ({
  name: "Acme",
  logoUrl: null,
  mode: "self-hosted",
  authMethods: ["password", "google"],
  signup: "open",
  ...overrides,
});

function renderCard(overrides: Partial<Parameters<typeof WorkspaceSignInCard>[0]> = {}) {
  const props: Parameters<typeof WorkspaceSignInCard>[0] = {
    identity: identity(),
    deploymentOrigin: ORIGIN,
    displayMode: "self-hosted",
    host: "happy-otter-123.convex.site",
    onSignIn: vi.fn(),
    onGoogleSignIn: vi.fn(),
    onCreateAccount: vi.fn(),
    onForgotPassword: vi.fn(),
    onJoinWorkspace: vi.fn(),
    onSelfHostedSignIn: vi.fn(),
    onSwitchWorkspace: vi.fn(),
    ...overrides,
  };
  return { ...render(<WorkspaceSignInCard {...props} />), props };
}

describe("WorkspaceSignInCard", () => {
  it("renders the Cloud-default state with exact copy and both quiet footer lines", () => {
    renderCard();
    expect(screen.getByRole("heading", { name: "Sign in to Rumik" })).toBeInTheDocument();
    expect(screen.getByText("Welcome back.")).toBeInTheDocument();
    expect(screen.queryByText(/Hosted by Rumik/)).toBeNull();
    expect(document.querySelector("[data-workspace-mark]")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByText("or with email")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveAttribute("placeholder", "you@company.com");
    expect(screen.getByLabelText("Password")).toHaveAttribute("placeholder", "Your password");
    expect(screen.getByRole("button", { name: "Forgot?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New here? Create an account" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Got an invite? Join a workspace" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Your team hosts its own Rumik? Sign in to a self-hosted workspace",
      }),
    ).toBeInTheDocument();
  });

  it("renders the selected-workspace state with the identity card and Switch action", async () => {
    const user = userEvent.setup();
    const { props } = renderCard({ hasWorkspace: true });
    expect(screen.getByRole("heading", { name: "Sign in to Acme" })).toBeInTheDocument();
    expect(screen.getByText("Use your Acme account.")).toBeInTheDocument();
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("Self-hosted")).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Switch" }));
    expect(props.onSwitchWorkspace).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Your team hosts its own Rumik/)).toBeNull();
  });

  it("omits controls whose callbacks were not provided, including Google and its separator", () => {
    const { unmount } = renderCard({
      hasWorkspace: true,
      onSwitchWorkspace: undefined,
      onForgotPassword: undefined,
      onCreateAccount: undefined,
      onJoinWorkspace: undefined,
      onSelfHostedSignIn: undefined,
      onGoogleSignIn: undefined,
    });
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Forgot?" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New here? Create an account" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Got an invite? Join a workspace" })).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Your team hosts its own Rumik? Sign in to a self-hosted workspace",
      }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByText("or with email")).toBeNull();
    unmount();

    renderCard({
      onSwitchWorkspace: undefined,
      onJoinWorkspace: undefined,
      onSelfHostedSignIn: undefined,
      onGoogleSignIn: undefined,
    });
    expect(screen.queryByRole("button", { name: "Switch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Got an invite? Join a workspace" })).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Your team hosts its own Rumik? Sign in to a self-hosted workspace",
      }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByText("or with email")).toBeNull();
  });

  it("hides Google and the separator when only password sign-in is offered", () => {
    renderCard({ identity: identity({ authMethods: ["password"] }) });
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByText("or with email")).toBeNull();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
  });

  it("hides the email form when only Google is offered, still showing an error", () => {
    renderCard({ identity: identity({ authMethods: ["google"] }), error: "Google failed" });
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.queryByText("or with email")).toBeNull();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Google failed");
  });

  it("hides account creation when signup is invite-only", () => {
    renderCard({ identity: identity({ signup: "invite-only" }) });
    expect(screen.queryByText(/Create an account/)).toBeNull();
  });

  it("reports typed credentials and calls the auth callbacks", async () => {
    const user = userEvent.setup();
    const { props } = renderCard();
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(props.onSignIn).toHaveBeenCalledWith({
      email: "ada@example.com",
      password: "correct horse",
    });
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(props.onGoogleSignIn).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Forgot?" }));
    expect(props.onForgotPassword).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "New here? Create an account" }));
    expect(props.onCreateAccount).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Got an invite? Join a workspace" }));
    expect(props.onJoinWorkspace).toHaveBeenCalledTimes(1);
  });

  it("renders notices, errors, busy state and the Google handoff slot", () => {
    renderCard({
      notice: <p role="status">Keychain unavailable</p>,
      googleHandoff: <p>Finish signing in in your browser, then come back to Rumik.</p>,
      error: "Wrong password",
      busy: true,
    });
    expect(screen.getByRole("status")).toHaveTextContent("Keychain unavailable");
    expect(screen.getByText(/Finish signing in in your browser/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Wrong password");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
  });

  it("never renders an img for a cross-origin logo in the selected identity card", () => {
    const { container } = renderCard({
      hasWorkspace: true,
      identity: identity({ logoUrl: "https://tracker.example/pixel.png" }),
    });
    expect(container.querySelector("img")).toBeNull();
  });
});
