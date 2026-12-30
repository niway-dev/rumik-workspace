import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { DesktopOnboarding } from "../desktop-onboarding";
import { Providers, WORKSPACE_A, createFakeConvex } from "./harness";

const INTEGRATIONS_URL = "https://rumik.test/w/acme/settings/integrations";
const NOT_SET_UP = /GitHub App is not set up on this deployment yet/;

async function renderGithubStep(setup: unknown) {
  const convex = createFakeConvex();
  convex.state.results.set("workspaces:getWorkspace", {
    ...WORKSPACE_A,
    issuePrefix: "ACM",
    timezone: "America/Lima",
    branchNameTemplate: "",
    me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Ada" },
  });
  convex.state.results.set("teams:listTeams", [{ teamId: "t1", name: "Core", key: "CORE" }]);
  convex.state.results.set("github:getSetupStatus", setup);
  render(
    <Providers convex={convex}>
      <DesktopOnboarding
        sessionName="Ada"
        email="a@x.io"
        webUrl="https://rumik.test"
        siteUrl="https://rumik.convex.site"
        hasWorkspaces={false}
        progress={{ step: "github", slug: "acme", createdWorkspaceId: "ws-a" }}
        onProgressChange={vi.fn()}
        onSignOut={async () => {}}
        onComplete={vi.fn()}
      />
    </Providers>,
  );
  expect(await screen.findByRole("heading", { name: "Connect GitHub" })).toBeInTheDocument();
  expect(screen.getByText(INTEGRATIONS_URL)).toBeInTheDocument();
}

describe("desktop onboarding, GitHub step", () => {
  beforeEach(() => {
    installFakeApi();
  });

  it("says the App is not set up and points at the setup instructions", async () => {
    await renderGithubStep({ configured: false, manifestSetupAllowed: false });
    expect(screen.getByText(NOT_SET_UP)).toBeInTheDocument();
    expect(screen.getByText(/to see the setup instructions/)).toBeInTheDocument();
  });

  it("offers the connection when the App is configured", async () => {
    await renderGithubStep({ configured: true, manifestSetupAllowed: false });
    expect(screen.queryByText(NOT_SET_UP)).toBeNull();
    expect(screen.getByText(/to connect the GitHub App/)).toBeInTheDocument();
  });

  // The window can be 600 px tall: the buttons must not scroll away with a long step.
  it("keeps the step's buttons outside the box that scrolls", async () => {
    await renderGithubStep({ configured: true, manifestSetupAllowed: false });
    const fields = document.querySelector("[data-flow-fields]");
    expect(fields).toContainElement(screen.getByRole("heading", { name: "Connect GitHub" }));
    for (const name of ["Back", "Skip for now", "Continue"]) {
      expect(fields).not.toContainElement(screen.getByRole("button", { name }));
    }
  });

  it("keeps the plain link when the server cannot answer the query", async () => {
    await renderGithubStep(new Error("Could not find public function"));
    expect(screen.queryByText(NOT_SET_UP)).toBeNull();
    expect(screen.getByText(/to connect the GitHub App/)).toBeInTheDocument();
  });
});
