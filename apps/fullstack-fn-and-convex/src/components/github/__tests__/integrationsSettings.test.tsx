import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GITHUB_APP_ENV_KEYS } from "@rumik/convex-api/convex/lib/githubCrypto";

let live: Record<string, unknown> = {};
const mutations = vi.hoisted(() => new Map<string, ReturnType<typeof import("vitest").vi.fn>>());
const toastError = vi.hoisted(() => vi.fn());
const nav = vi.hoisted(() => ({ goToGitHub: vi.fn(), postManifestToGitHub: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("../navigation", () => nav);
vi.mock("@tanstack/react-router", () => ({
  Link: ({ params, children }: { params: { teamKey: string }; children?: React.ReactNode }) => (
    <a href={`/team/${params.teamKey}`}>{children}</a>
  ),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
  }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  const { vi: viMock } = await import("vitest");
  return {
    useMutation: (ref: never) => {
      const name = nameOf(ref);
      if (!mutations.has(name))
        mutations.set(
          name,
          viMock.fn(async () => undefined),
        );
      return mutations.get(name);
    },
  };
});

import { IntegrationsSettings } from "../integrations-settings";

const status = (overrides: Record<string, unknown> = {}) => ({
  configured: false,
  source: null,
  appSlug: null,
  appHtmlUrl: null,
  manifestSetupAllowed: false,
  problem: null,
  instanceMode: "self-hosted",
  installations: [],
  installation: null,
  ...overrides,
});
const mutation = (name: string) => {
  const fn = mutations.get(name);
  if (fn === undefined) throw new Error(`${name} was never requested`);
  return fn;
};
const props = { workspaceId: "w1", slug: "acme", isOwner: true, isAdmin: true };

beforeEach(() => {
  mutations.clear();
  live = { "github:getSetupStatus": status() };
});
afterEach(() => vi.clearAllMocks());

describe("Settings → Integrations (AC15)", () => {
  it("renders nothing until the status loads", () => {
    live = {};
    const { container } = render(<IntegrationsSettings {...props} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("links only the teams the viewer can open", () => {
    live = {
      "github:getSetupStatus": status(),
      "teams:listTeams": [
        { teamId: "t1", key: "COR", name: "Core", isMember: true },
        { teamId: "t2", key: "OPS", name: "Ops", isMember: false },
      ],
    };
    const { rerender } = render(<IntegrationsSettings {...props} />);
    expect(screen.getByText("Ops")).toBeInTheDocument();

    rerender(<IntegrationsSettings {...props} isOwner={false} isAdmin={false} />);
    expect(screen.getByText("Core")).toBeInTheDocument();
    expect(screen.queryByText("Ops")).toBeNull();
  });

  it("toggles the public choice from its words", async () => {
    live = { "github:getSetupStatus": status({ manifestSetupAllowed: true }) };
    const user = userEvent.setup();
    render(<IntegrationsSettings {...props} />);
    await user.type(screen.getByLabelText(/GitHub organization/), "acme");
    await user.click(screen.getByText("Public App (installable by other organizations)"));
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  });

  it("starts the Manifest Flow for an allowed operator with the org and the public choice", async () => {
    live = { "github:getSetupStatus": status({ manifestSetupAllowed: true }) };
    mutations.set(
      "github:startManifestSetup",
      vi.fn(async () => ({
        formActionUrl: "https://github.com/organizations/acme/settings/apps/new?state=s",
        manifestJson: "{}",
      })),
    );
    const user = userEvent.setup();
    render(<IntegrationsSettings {...props} />);
    await user.type(screen.getByLabelText(/GitHub organization/), "acme");
    await user.click(screen.getByLabelText(/Public App/));
    await user.click(screen.getByRole("button", { name: "Create GitHub App" }));
    await waitFor(() =>
      expect(nav.postManifestToGitHub).toHaveBeenCalledWith(
        "https://github.com/organizations/acme/settings/apps/new?state=s",
        "{}",
      ),
    );
    expect(mutation("github:startManifestSetup")).toHaveBeenCalledWith({
      workspaceId: "w1",
      returnPath: "/w/acme/settings/integrations",
      orgLogin: "acme",
      isPublic: true,
    });
  });

  it("sends neither org nor public flag when the App is created under the personal account", async () => {
    live = { "github:getSetupStatus": status({ manifestSetupAllowed: true }) };
    mutations.set(
      "github:startManifestSetup",
      vi.fn(async () => ({
        formActionUrl: "https://github.com/settings/apps/new?state=s",
        manifestJson: "{}",
      })),
    );
    const user = userEvent.setup();
    render(<IntegrationsSettings {...props} />);
    expect(screen.queryByLabelText(/Public App/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Create GitHub App" }));
    await waitFor(() =>
      expect(mutation("github:startManifestSetup")).toHaveBeenCalledWith({
        workspaceId: "w1",
        returnPath: "/w/acme/settings/integrations",
      }),
    );
  });

  it("offers no form and explains what works when the App is not enabled", async () => {
    const user = userEvent.setup();
    render(<IntegrationsSettings {...props} />);

    expect(screen.queryByRole("button", { name: "Create GitHub App" })).toBeNull();
    expect(screen.getByText("Not set up on this instance")).toBeInTheDocument();
    expect(screen.getByText(/read-only GitHub App/)).toBeInTheDocument();
    expect(screen.getByText(/Branch names already work without it/)).toBeInTheDocument();
    expect(screen.queryByText(/instance operator sets/)).toBeNull();

    const operator = screen.getByText(/For instance operators/);
    expect(operator.closest("details")).not.toHaveAttribute("open");
    await user.click(operator);

    expect(screen.getByText(/GITHUB_APP_MANIFEST_SETUP_ENABLED true/)).toBeInTheDocument();
    expect(screen.getAllByText(/INSTANCE_OPERATOR_EMAILS/).length).toBeGreaterThan(0);
    for (const name of GITHUB_APP_ENV_KEYS) {
      expect(screen.getAllByText(new RegExp(name)).length).toBeGreaterThan(0);
    }
    expect(
      screen.getByText(/cat <app-private-key\.pem> \| bunx convex env set GITHUB_APP_PRIVATE_KEY/),
    ).toBeInTheDocument();

    // Pasted unedited, neither block may store a placeholder: the allowlist line is commented out
    // and an unquoted `<placeholder>` is a shell syntax error.
    const manifest = screen.getByLabelText("Manifest setup commands").textContent ?? "";
    expect(manifest).toContain("# bunx convex env set INSTANCE_OPERATOR_EMAILS");
    expect(manifest).not.toMatch(/^bunx convex env set INSTANCE_OPERATOR_EMAILS/m);
    const credentials = screen.getByLabelText("GitHub App credential commands").textContent ?? "";
    expect(credentials).toContain("bunx convex env set GITHUB_APP_ID <id>");
    expect(credentials).not.toMatch(/"</);
  });

  it("explains a half-set environment instead of offering a setup", () => {
    live = { "github:getSetupStatus": status({ problem: "PARTIAL_ENV_CONFIG" }) };
    render(<IntegrationsSettings {...props} />);
    expect(screen.getByText(/only some of the GitHub App variables/)).toBeInTheDocument();
    const credentials = screen.getByLabelText("GitHub App credential commands").textContent ?? "";
    for (const name of GITHUB_APP_ENV_KEYS) expect(credentials).toContain(name);
    expect(credentials).toContain("# Add --prod to each command");
    expect(screen.queryByLabelText("Manifest setup commands")).toBeNull();
    expect(screen.queryByText("Organization")).toBeNull();
  });

  it("lets the owner install a configured App, and sends the browser to the URL the server minted", async () => {
    live = {
      "github:getSetupStatus": status({
        configured: true,
        source: "env",
        appSlug: "rumik",
        appHtmlUrl: "https://github.com/apps/rumik",
      }),
    };
    mutations.set(
      "github:startInstallation",
      vi.fn(async () => ({
        installUrl: "https://github.com/apps/rumik/installations/new?state=s",
      })),
    );
    const user = userEvent.setup();
    render(<IntegrationsSettings {...props} />);
    expect(screen.getByText("Environment")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "rumik" })).toHaveAttribute(
      "href",
      "https://github.com/apps/rumik",
    );
    await user.click(screen.getByRole("button", { name: "Connect GitHub" }));
    await waitFor(() =>
      expect(nav.goToGitHub).toHaveBeenCalledWith(
        "https://github.com/apps/rumik/installations/new?state=s",
      ),
    );
    expect(mutation("github:startInstallation")).toHaveBeenCalledWith({
      workspaceId: "w1",
      returnPath: "/w/acme/settings/integrations",
    });
  });

  it("tells an admin who is not the owner that only the owner installs", () => {
    live = {
      "github:getSetupStatus": status({
        configured: true,
        source: "manifest",
        appSlug: "rumik",
        appHtmlUrl: "javascript:alert(1)",
      }),
    };
    render(<IntegrationsSettings {...props} isOwner={false} />);
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).toBeNull();
    expect(screen.getByText(/Only the workspace owner can connect one/)).toBeInTheDocument();
    // An unsafe App URL never becomes a link.
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("lists every connected account with its state, and lets only the owner disconnect one or add another", async () => {
    live = {
      "github:getSetupStatus": status({
        configured: true,
        source: "env",
        appSlug: "rumik",
        appHtmlUrl: "https://github.com/apps/rumik",
        installations: [
          {
            installationId: "9",
            accountLogin: "acme",
            accountType: "Organization",
            status: "degraded",
            statusMessage: "GitHub refused the last request",
          },
          {
            installationId: "10",
            accountLogin: "octocat",
            accountType: "User",
            status: "active",
            statusMessage: null,
          },
        ],
      }),
    };
    const user = userEvent.setup();
    const { rerender } = render(<IntegrationsSettings {...props} />);
    expect(screen.getByText("Degraded")).toBeInTheDocument();
    expect(screen.getByText("GitHub refused the last request")).toBeInTheDocument();
    expect(screen.getByText("octocat")).toBeInTheDocument();
    expect(screen.getByText("Personal account")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect another account" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Disconnect octocat" }));
    await waitFor(() =>
      expect(mutation("github:disconnectInstallation")).toHaveBeenCalledWith({
        workspaceId: "w1",
        installationId: "10",
      }),
    );
    rerender(<IntegrationsSettings {...props} isOwner={false} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows no App details or setup instructions on Rumik Cloud", () => {
    live = {
      "github:getSetupStatus": status({
        instanceMode: "cloud",
        configured: true,
        source: "env",
        appSlug: "rumik-app",
        appHtmlUrl: "https://github.com/apps/rumik-app",
      }),
    };
    const { unmount } = render(<IntegrationsSettings {...props} />);
    expect(screen.getByRole("button", { name: "Connect GitHub" })).toBeInTheDocument();
    expect(screen.queryByText("Environment")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    unmount();

    for (const problem of [null, "PARTIAL_ENV_CONFIG"]) {
      live = { "github:getSetupStatus": status({ instanceMode: "cloud", problem }) };
      const view = render(<IntegrationsSettings {...props} />);
      expect(screen.getByText(/not available on Rumik Cloud right now/)).toBeInTheDocument();
      expect(screen.queryByText(/instance operators/)).toBeNull();
      expect(screen.queryByText(/GITHUB_APP_/)).toBeNull();
      view.unmount();
    }
  });

  it("toasts a server refusal", async () => {
    live = {
      "github:getSetupStatus": status({
        configured: true,
        source: "env",
        appSlug: "r",
        appHtmlUrl: null,
      }),
    };
    mutations.set(
      "github:startInstallation",
      vi.fn(async () => {
        throw new Error("boom");
      }),
    );
    const user = userEvent.setup();
    render(<IntegrationsSettings {...props} />);
    await user.click(screen.getByRole("button", { name: "Connect GitHub" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(nav.goToGitHub).not.toHaveBeenCalled();
  });
});
