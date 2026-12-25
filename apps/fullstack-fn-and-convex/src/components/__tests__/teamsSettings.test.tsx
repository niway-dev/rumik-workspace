import { expectOverlayContract } from "@rumik/web-ui/testing";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createTeam = vi.fn();
const teams = [
  { teamId: "t1", key: "ENG", name: "Engineering", isMember: true },
  { teamId: "t2", key: "OPS", name: "Operations", isMember: false },
];

vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: teams }) }));
vi.mock("convex/react", () => ({ useMutation: () => createTeam }));
vi.mock("@rumik/sync-react", () => ({
  useWorkspaceDirectory: () => ({
    state: "ready",
    teams: [
      { id: "t1", leads: [{ id: "m2", displayName: "Ana R." }], memberCount: 4 },
      { id: "t2", leads: [], memberCount: 0 },
    ],
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    hash,
    children,
    ...props
  }: {
    to: string;
    params: { slug: string; teamKey?: string };
    hash?: string;
    children?: ReactNode;
  }) => (
    <a
      {...props}
      href={`${to.replace("$slug", params.slug).replace("$teamKey", params.teamKey ?? "")}${hash ? `#${hash}` : ""}`}
    >
      {children}
    </a>
  ),
  useLocation: ({ select }: { select: (value: unknown) => unknown }) =>
    select({ hash: "", pathname: "/w/acme/settings/teams", state: {} }),
}));

import { TeamsSettingsPage } from "../settings/teams-page";

const mount = (isAdmin: boolean) =>
  render(<TeamsSettingsPage slug="acme" workspaceId="w1" isAdmin={isAdmin} />);

const cellsOf = (name: string) =>
  within(screen.getByRole("row", { name: new RegExp(name) }))
    .getAllByRole("cell")
    .map((cell) => cell.textContent);

beforeEach(() => {
  createTeam.mockReset();
  createTeam.mockResolvedValue({ teamId: "t3" });
});

describe("TeamsSettingsPage", () => {
  it("lists an admin every team with its key, lead and head count", () => {
    mount(true);
    expect(cellsOf("Engineering")).toEqual(["Engineering", "ENG", "Ana R.", "4", "Settings"]);
    expect(cellsOf("Operations")).toEqual(["Operations", "OPS", "—", "0", "Settings"]);
    expect(screen.getByRole("link", { name: "Settings of Engineering" })).toHaveAttribute(
      "href",
      "/w/acme/team/ENG/settings",
    );
  });

  it("lists a member their teams and offers no new one", () => {
    mount(false);
    expect(screen.getByRole("link", { name: "Engineering" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Operations" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New team" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Workspace page" })).toHaveAttribute(
      "href",
      "/w/acme/workspace#teams",
    );
  });

  it("creates a team with an upper-case key", async () => {
    const user = userEvent.setup();
    mount(true);
    await user.click(screen.getByRole("button", { name: "New team" }));
    await user.type(screen.getByLabelText("Name"), " Support ");
    await user.type(screen.getByLabelText("Key (2 to 5 capital letters)"), "sup");
    await user.click(screen.getByRole("button", { name: "Create team" }));
    expect(createTeam).toHaveBeenCalledWith({ workspaceId: "w1", name: "Support", key: "SUP" });
  });

  it("opens the new team dialog with the keyboard contract", async () => {
    mount(true);
    await expectOverlayContract({
      source: "apps/fullstack-fn-and-convex/src/components/settings/teams-page.tsx",
      trigger: () => screen.getByRole("button", { name: "New team" }),
      overlay: () => screen.queryByRole("dialog"),
      modal: true,
    });
    expect(createTeam).not.toHaveBeenCalled();
  });
});
