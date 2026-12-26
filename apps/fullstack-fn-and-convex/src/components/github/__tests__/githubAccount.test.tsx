import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let live: Record<string, unknown> = {};
let failed = false;
let account = { ready: true, login: null as string | null };
const mutations = vi.hoisted(() => new Map<string, ReturnType<typeof import("vitest").vi.fn>>());
const nav = vi.hoisted(() => ({ goToGitHub: vi.fn(), postManifestToGitHub: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("../navigation", () => nav);
vi.mock("@rumik/sync-react", () => ({ useGitHubAccount: () => account }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
    isError: failed,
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
          viMock.fn(async () => ({ authorizeUrl: "https://github.com/login/oauth/authorize?x=1" })),
        );
      return mutations.get(name);
    },
  };
});

import { GitHubAccountCard } from "../github-account-card";

beforeEach(() => {
  mutations.clear();
  live = { "github:getSetupStatus": { configured: true } };
  account = { ready: true, login: null };
  failed = false;
});
afterEach(() => vi.clearAllMocks());

describe("GitHub account card (AC15, AC16)", () => {
  it("offers nothing to connect until the App is set up, unless there is a login to disconnect", () => {
    live = { "github:getSetupStatus": { configured: false } };
    const { rerender } = render(<GitHubAccountCard workspaceId="w1" slug="acme" />);
    expect(screen.getByText("GitHub is not set up on this server yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    account = { ready: true, login: "octocat" };
    rerender(<GitHubAccountCard workspaceId="w1" slug="acme" />);
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });

  it("connects through GitHub's authorization page and returns to Connected accounts", async () => {
    const user = userEvent.setup();
    render(<GitHubAccountCard workspaceId="w1" slug="acme" />);
    await user.click(screen.getByRole("button", { name: "Connect GitHub" }));
    await waitFor(() =>
      expect(nav.goToGitHub).toHaveBeenCalledWith("https://github.com/login/oauth/authorize?x=1"),
    );
    expect(mutations.get("github:startUserOAuth")).toHaveBeenCalledWith({
      workspaceId: "w1",
      returnPath: "/w/acme/settings/accounts",
    });
  });

  it("shows the synced login and disconnects it", async () => {
    account = { ready: true, login: "octocat" };
    const user = userEvent.setup();
    render(<GitHubAccountCard workspaceId="w1" slug="acme" />);
    expect(screen.getByText(/Connected as @octocat\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(mutations.get("github:disconnectExternalIdentity")).toHaveBeenCalledWith({
        workspaceId: "w1",
      }),
    );
  });

  it("says the setup could not load, and still lets a connected member disconnect", () => {
    live = {};
    failed = true;
    const { rerender } = render(<GitHubAccountCard workspaceId="w1" slug="acme" />);
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByText(/Could not load/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();

    account = { ready: true, login: "octocat" };
    rerender(<GitHubAccountCard workspaceId="w1" slug="acme" />);
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });

  it("does not claim 'not connected' while the replica is still loading", () => {
    account = { ready: false, login: null };
    render(<GitHubAccountCard workspaceId="w1" slug="acme" />);
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).toBeNull();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });
});
