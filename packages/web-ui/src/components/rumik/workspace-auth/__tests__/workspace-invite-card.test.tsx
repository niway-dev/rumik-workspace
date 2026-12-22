import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DeploymentIdentity } from "@rumik/domain/deployment";
import { WorkspaceInviteCard, type InvitePreview } from "../workspace-invite-card";

const ORIGIN = "https://happy-otter-123.convex.site";

const identity = (overrides: Partial<DeploymentIdentity> = {}): DeploymentIdentity => ({
  name: "Acme",
  logoUrl: null,
  mode: "self-hosted",
  authMethods: ["password", "google"],
  signup: "invite-only",
  ...overrides,
});

const preview = (overrides: Partial<InvitePreview> = {}): InvitePreview => ({
  workspaceName: "Rumik Core",
  role: "member",
  invitedByName: "Cristian",
  emailHint: "a***@example.com",
  expired: false,
  teamNames: ["Engineering"],
  ...overrides,
});

function renderCard(overrides: Partial<Parameters<typeof WorkspaceInviteCard>[0]> = {}) {
  const props: Parameters<typeof WorkspaceInviteCard>[0] = {
    identity: identity(),
    deploymentOrigin: ORIGIN,
    displayMode: "self-hosted",
    host: "happy-otter-123.convex.site",
    preview: preview(),
    onCreateAccount: vi.fn(),
    onGoogleSignIn: vi.fn(),
    onSignIn: vi.fn(),
    onAccept: vi.fn(),
    onSignOutAndSwitch: vi.fn(),
    onBack: vi.fn(),
    onGoToRumik: vi.fn(),
    ...overrides,
  };
  return { ...render(<WorkspaceInviteCard {...props} />), props };
}

describe("WorkspaceInviteCard", () => {
  it("renders the exact header, inviter subtitle, email hint and self-hosted notice", () => {
    const { container } = renderCard();
    expect(screen.getByRole("heading", { name: "Join Rumik Core on Rumik" })).toBeInTheDocument();
    expect(
      screen.getByText("Cristian invited you as a member of the Engineering team."),
    ).toBeInTheDocument();
    expect(screen.getByText("Invitation for a***@example.com")).toBeInTheDocument();
    expect(screen.getByText("Self-hosted by Acme")).toBeInTheDocument();
    expect(
      screen.getByText("This workspace runs on Acme's own Convex account, not on Rumik Cloud."),
    ).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(screen.queryByText("Hosted by Rumik")).toBeNull();
    expect(container.querySelector("[data-workspace-mark]")).not.toBeNull();
  });

  it("formats inviter, role and team variants exactly", () => {
    const caseA = renderCard({
      preview: preview({ invitedByName: "", role: "admin", teamNames: ["Design", "Sales"] }),
    });
    expect(
      screen.getByText("A workspace admin invited you as an admin of Design, Sales."),
    ).toBeInTheDocument();
    caseA.unmount();
    renderCard({ preview: preview({ invitedByName: "Ada", teamNames: [] }) });
    expect(screen.getByText("Ada invited you as a member.")).toBeInTheDocument();
  });

  it("shows Hosted by Rumik for a resolved cloud deployment and no self-hosted notice", () => {
    renderCard({
      displayMode: "cloud",
      identity: identity({ name: "Rumik Cloud", mode: "cloud" }),
      host: "cloud-otter-123.convex.site",
    });
    expect(screen.getByText("Hosted by Rumik")).toBeInTheDocument();
    expect(screen.queryByText(/Self-hosted by/)).toBeNull();
    expect(screen.queryByText("cloud-otter-123.convex.site")).toBeNull();
  });

  it("offers account creation even on an invite-only deployment and reports the typed values", async () => {
    const user = userEvent.setup();
    const { props } = renderCard();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByText("or with email")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeRequired();
    await user.type(screen.getByLabelText("Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Create account and join" }));
    expect(props.onCreateAccount).toHaveBeenCalledWith({
      name: "Ada Lovelace",
      email: "ada@example.com",
      password: "correct horse",
    });
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(props.onGoogleSignIn).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByRole("button", { name: "Already have an account in Rumik Core? Sign in" }),
    );
    expect(props.onSignIn).toHaveBeenCalledTimes(1);
  });

  it("hides Google when it is not an auth method but keeps the email form", () => {
    renderCard({ identity: identity({ authMethods: ["password"] }) });
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByText("or with email")).toBeNull();
    expect(screen.getByRole("button", { name: "Create account and join" })).toBeInTheDocument();
  });

  it("shows only Google on a Google-only deployment and still shows an error", () => {
    renderCard({
      identity: identity({ authMethods: ["google"] }),
      error: "Google sign-up failed",
    });
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.queryByText("or with email")).toBeNull();
    expect(screen.queryByRole("button", { name: "Create account and join" })).toBeNull();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Google sign-up failed");
  });

  it("omits Google and its separator when Google has no callback", () => {
    renderCard({ onGoogleSignIn: undefined });
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByText("or with email")).toBeNull();
    expect(screen.getByRole("button", { name: "Create account and join" })).toBeInTheDocument();
  });

  it("omits accept and sign-out buttons when they have no callbacks", () => {
    renderCard({
      signedInEmail: "ada@example.com",
      onAccept: undefined,
      onSignOutAndSwitch: undefined,
    });
    expect(screen.getByText(/Signed in as/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept invitation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign out and switch account" })).toBeNull();
  });

  it("offers Back in the ready states when a callback is given", async () => {
    const user = userEvent.setup();
    const first = renderCard();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(first.props.onBack).toHaveBeenCalledTimes(1);
    first.unmount();
    const signedIn = renderCard({ signedInEmail: "ada@example.com" });
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(signedIn.props.onBack).toHaveBeenCalledTimes(1);
  });

  it("renders the signed-in accept state with the wrong-account error slot", async () => {
    const user = userEvent.setup();
    const { props } = renderCard({
      signedInEmail: "ada@example.com",
      error: "This invitation was issued to a different email address.",
    });
    expect(screen.getByText(/Signed in as/)).toHaveTextContent("Signed in as ada@example.com");
    expect(screen.getByRole("alert")).toHaveTextContent("different email address");
    expect(screen.queryByLabelText("Name")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Accept invitation" }));
    expect(props.onAccept).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Sign out and switch account" }));
    expect(props.onSignOutAndSwitch).toHaveBeenCalledTimes(1);
  });

  it("renders the null and expired states without sign-in calls to action", async () => {
    const user = userEvent.setup();
    const invalid = renderCard({ preview: null });
    expect(screen.getByText("This invitation is no longer valid.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(invalid.props.onBack).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Go to Rumik" }));
    expect(invalid.props.onGoToRumik).toHaveBeenCalledTimes(1);
    invalid.unmount();

    renderCard({ preview: preview({ expired: true }) });
    expect(
      screen.getByText("This invitation has expired. Ask a workspace admin for a new link."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create account and join" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Accept invitation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
  });

  it("omits null-state actions whose callbacks were not provided", () => {
    renderCard({ preview: null, onBack: undefined });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.getByRole("button", { name: "Go to Rumik" })).toBeInTheDocument();
  });

  it("shows provenance for the target only and never leaks a token in any shape", () => {
    const token = "A".repeat(43);
    const longSegment = "B".repeat(44);
    const cases: Array<[string, string | null]> = [
      [`happy-otter-123/${token}`, "happy-otter-123"],
      [`happy-otter-123/${token}/`, "happy-otter-123"],
      [`happy-otter-123/${token}?x=1`, "happy-otter-123"],
      [`happy-otter-123/${token}#y`, "happy-otter-123"],
      [`happy-otter-123/${token}#t=${token}`, "happy-otter-123"],
      [`happy-otter-123#token=${token}`, "happy-otter-123"],
      [`happy-otter-123/${token}\n`, "happy-otter-123"],
      [`happy-otter-123/${longSegment}`, "happy-otter-123"],
      [`https://rumik.dev/join#happy-otter-123/${token}`, "happy-otter-123"],
      [`https://rumik.dev/join#happy-otter-123/${token}#${token}1`, "happy-otter-123"],
      [`rumik://join#happy-otter-123/${token}`, "happy-otter-123"],
      [
        `https://rumik.dev/join?server=https%3A%2F%2Fhappy-otter-123.convex.site&token=${token}`,
        null,
      ],
      [`rumik.dev/join?server=https%3A%2F%2Fhappy-otter-123.convex.site&token=${token}`, null],
      [`rumik://join?server=https%3A%2F%2Fhappy-otter-123.convex.site&token=${token}`, null],
      [`https%3A%2F%2Fx.example%2F${token}`, null],
      ["notahost", null],
    ];
    for (const [raw, expected] of cases) {
      const view = renderCard({ openedFromTarget: raw });
      const text = view.container.textContent ?? "";
      expect(text, raw).not.toContain(token);
      expect(text, raw).not.toContain(longSegment);
      expect(text, raw).not.toContain("#y");
      if (expected === null) {
        expect(screen.queryByText(/Opened from/), raw).toBeNull();
      } else {
        expect(screen.getByText(`Opened from rumik.dev/join#${expected}`), raw).toBeInTheDocument();
      }
      view.unmount();
    }

    const longSlug = `${"a".repeat(20)}-${"b".repeat(22)}`;
    expect(longSlug).toHaveLength(43);
    renderCard({ openedFromTarget: longSlug });
    expect(screen.getByText(`Opened from rumik.dev/join#${longSlug}`)).toBeInTheDocument();
  });

  it("never renders an img for a cross-origin logo", () => {
    const { container } = renderCard({
      identity: identity({ logoUrl: "https://tracker.example/pixel.png" }),
    });
    expect(container.querySelector("img")).toBeNull();
  });
});
