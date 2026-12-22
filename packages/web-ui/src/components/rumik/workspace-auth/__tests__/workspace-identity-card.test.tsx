import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DeploymentIdentity } from "@rumik/domain/deployment";
import { WorkspaceIdentityCard } from "../workspace-identity-card";

const ORIGIN = "https://happy-otter-123.convex.site";
const CLOUD_ORIGIN = "https://cloud-otter-123.convex.site";

const identity = (overrides: Partial<DeploymentIdentity> = {}): DeploymentIdentity => ({
  name: "Acme",
  logoUrl: null,
  mode: "self-hosted",
  authMethods: ["password"],
  signup: "open",
  ...overrides,
});

describe("WorkspaceIdentityCard", () => {
  it("shows the workspace name first, then the pill and secondary mono host", () => {
    const { container } = render(
      <WorkspaceIdentityCard
        identity={identity()}
        deploymentOrigin={ORIGIN}
        displayMode="self-hosted"
        host="happy-otter-123.convex.site"
      />,
    );
    const text = container.textContent ?? "";
    expect(text.indexOf("Acme")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Acme")).toBeLessThan(text.indexOf("happy-otter-123.convex.site"));
    expect(screen.getByText("Self-hosted")).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(screen.queryByText("Hosted by Rumik")).toBeNull();
  });

  it("shows the Cloud tag and Hosted by Rumik only for a resolved cloud deployment", () => {
    render(
      <WorkspaceIdentityCard
        identity={identity({ name: "Rumik Cloud", mode: "cloud" })}
        deploymentOrigin={CLOUD_ORIGIN}
        displayMode="cloud"
        host="cloud-otter-123.convex.site"
      />,
    );
    expect(screen.getByText("Cloud")).toBeInTheDocument();
    expect(screen.getByText("Hosted by Rumik")).toBeInTheDocument();
    expect(screen.queryByText("cloud-otter-123.convex.site")).toBeNull();
  });

  it("shows a secondary self-hosted web host, never for a resolved cloud deployment", () => {
    const { unmount } = render(
      <WorkspaceIdentityCard
        identity={identity()}
        deploymentOrigin={ORIGIN}
        displayMode="self-hosted"
        host="happy-otter-123.convex.site"
        secondaryHost="app.acme.example"
      />,
    );
    expect(screen.getByText("app.acme.example")).toBeInTheDocument();
    unmount();
    render(
      <WorkspaceIdentityCard
        identity={identity({ name: "Rumik Cloud", mode: "cloud" })}
        deploymentOrigin={CLOUD_ORIGIN}
        displayMode="cloud"
        host="cloud-otter-123.convex.site"
        secondaryHost="app.rumik.dev"
      />,
    );
    expect(screen.queryByText("app.rumik.dev")).toBeNull();
  });

  it("never shows Cloud or Hosted by Rumik for an untrusted host claiming Cloud", () => {
    const { container } = render(
      <WorkspaceIdentityCard
        identity={identity({ name: "Rumik Cloud", mode: "cloud" })}
        deploymentOrigin={ORIGIN}
        displayMode="self-hosted"
        host="happy-otter-123.convex.site"
      />,
    );
    expect(screen.queryByText("Cloud", { exact: true })).toBeNull();
    expect(screen.queryByText("Hosted by Rumik")).toBeNull();
    expect(screen.getByText("Self-hosted")).toBeInTheDocument();
    expect(screen.getByText("happy-otter-123.convex.site")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders a right action slot and the found state", () => {
    const { container } = render(
      <WorkspaceIdentityCard
        identity={identity()}
        deploymentOrigin={ORIGIN}
        displayMode="self-hosted"
        host="happy-otter-123.convex.site"
        found
        action={<button type="button">Switch</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Switch" })).toBeInTheDocument();
    expect(container.querySelector("[data-found='true']")).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("rejects a cross-origin logo in the card", () => {
    const { container } = render(
      <WorkspaceIdentityCard
        identity={identity({ logoUrl: "https://tracker.example/pixel.png" })}
        deploymentOrigin={ORIGIN}
        displayMode="self-hosted"
        host="happy-otter-123.convex.site"
      />,
    );
    expect(container.querySelector("img")).toBeNull();
  });
});
