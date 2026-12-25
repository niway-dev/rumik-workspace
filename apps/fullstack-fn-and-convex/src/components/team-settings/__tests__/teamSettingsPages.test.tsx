import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { calls, navigate, toastSuccess, toastError } = vi.hoisted(() => ({
  calls: vi.fn(),
  navigate: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
let role: "admin" | "member" = "member";
let team = { myRole: null as "lead" | "member" | null, isMember: true };
let queried: string[] = [];

vi.mock("convex/react", () => ({
  useMutation: (reference: never) => (args: unknown) => calls(getFunctionName(reference), args),
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.mock("@rumik/sync-react", () => ({
  useReplicaRows: () => undefined,
  useTeamSprints: () => ({ zone: "America/Lima" }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    if (options.queryKey[2] === "skip") return { data: undefined };
    const name = getFunctionName(options.queryKey[1] as never);
    queried.push(name);
    const live: Record<string, unknown> = {
      "workspaces:getWorkspace": { timezone: "America/Bogota" },
      "teams:listTeamMembers": [{ memberId: "m1", displayName: "Ada Lovelace", role: "lead" }],
      "joinRequests:listTeamJoinRequests": [],
      "members:listMembers": [],
    };
    return { data: live[name] };
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useLocation: ({ select }: { select: (location: unknown) => unknown }) =>
    select({ hash: "", state: {} }),
  useNavigate: () => navigate,
  Link: ({ children }: { children?: ReactNode }) => <a href="/team">{children}</a>,
}));
vi.mock("@/hooks/use-workspace", () => ({
  useWorkspaceBySlug: () => ({ status: "ready", workspaceId: "w1", role }),
  useTeamByKey: () => ({
    status: "ready",
    teamId: "t1",
    name: "Engineering",
    key: "ENG",
    timezone: null,
    ...team,
  }),
}));
vi.mock("@/components/sprints/sprints-screen", () => ({
  TeamSprintsPanel: ({ canManage }: { canManage: boolean }) => (
    <p>Sprint list, {canManage ? "managed" : "read only"}</p>
  ),
}));

import { TeamGeneral } from "../team-general";
import { TeamMembers } from "../team-members";
import { TeamSettingsPage, type TeamSettingsContext } from "../team-settings-page";
import { TeamSprints } from "../team-sprints";

const show = (page: (context: TeamSettingsContext) => ReactNode) =>
  render(
    <TeamSettingsPage slug="acme" teamKey="ENG" page="team-general">
      {page}
    </TeamSettingsPage>,
  );
const general = () => show((context) => <TeamGeneral {...context} />);
const members = () => show((context) => <TeamMembers {...context} />);
const sprints = () => show((context) => <TeamSprints {...context} />);

const viewers = {
  "an admin outside the team": { role: "admin", myRole: null, isMember: false },
  "a lead": { role: "member", myRole: "lead", isMember: true },
  "a member": { role: "member", myRole: "member", isMember: true },
  "someone outside the team": { role: "member", myRole: null, isMember: false },
} as const;
const as = (viewer: keyof typeof viewers) => {
  role = viewers[viewer].role;
  team = { myRole: viewers[viewer].myRole, isMember: viewers[viewer].isMember };
};

beforeEach(() => {
  calls.mockReset();
  calls.mockResolvedValue(null);
  navigate.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  queried = [];
});

describe("team settings permissions", () => {
  it.each(["an admin outside the team", "a lead"] as const)("lets %s manage", (viewer) => {
    as(viewer);
    general();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Engineering");
  });

  it("shows a member the values only", () => {
    as("a member");
    general();
    expect(screen.getByText("Engineering", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(queried).not.toContain("joinRequests:listTeamJoinRequests");
  });

  it("asks the server for nothing a member may not read", () => {
    as("a member");
    members();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(queried).toEqual(["teams:listTeamMembers"]);
  });

  it("keeps the roster from someone outside the team", () => {
    as("someone outside the team");
    members();
    expect(screen.getByText("Join Engineering to see its members.")).toBeInTheDocument();
    expect(queried).toEqual([]);
  });
});

describe("team General", () => {
  it("moves to the new key and stays on the page", async () => {
    const user = userEvent.setup();
    as("a lead");
    general();

    const key = screen.getByRole("textbox", { name: "Key" });
    await user.clear(key);
    await user.type(key, "core{Enter}");

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/w/$slug/team/$teamKey/settings",
        params: { slug: "acme", teamKey: "CORE" },
        replace: true,
      }),
    );
    expect(calls).toHaveBeenCalledWith("teams:updateTeam", {
      workspaceId: "w1",
      teamId: "t1",
      key: "CORE",
    });
  });

  it("says why a time zone was refused, as the picker cannot", async () => {
    const user = userEvent.setup();
    as("a lead");
    calls.mockRejectedValue(
      new ConvexError({ code: "VALIDATION", field: "timezone", message: "Unknown time zone" }),
    );
    general();

    const picker = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(picker);
    await user.type(picker, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Check the form and try again."));
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("shows a refused key on its field and stays on the old one", async () => {
    const user = userEvent.setup();
    as("a lead");
    calls.mockRejectedValue(
      new ConvexError({ code: "CONFLICT", field: "key", message: "Team key is already taken" }),
    );
    general();

    await user.type(screen.getByRole("textbox", { name: "Key" }), "X{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("That team key is already in use.");
    expect(toastError).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("only toasts a failure that names no field, and stays on the old key", async () => {
    const user = userEvent.setup();
    as("a lead");
    calls.mockRejectedValue(new Error("Network down"));
    general();

    await user.type(screen.getByRole("textbox", { name: "Key" }), "X{Enter}");

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("team Sprints", () => {
  it("names the closing zone and links a lead to where it is set", () => {
    as("a lead");
    sprints();
    expect(screen.getByText("In the team’s time zone: America/Lima.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Change time zone" })).toBeInTheDocument();
    expect(screen.getByText("Sprint list, managed")).toBeInTheDocument();
  });

  it("gives a member the list and no way to the zone", () => {
    as("a member");
    sprints();
    expect(screen.queryByRole("link", { name: "Change time zone" })).not.toBeInTheDocument();
    expect(screen.getByText("Sprint list, read only")).toBeInTheDocument();
  });

  it("asks an admin outside the team to join before listing sprints", () => {
    as("an admin outside the team");
    sprints();
    expect(screen.getByText("Join Engineering to see its sprints.")).toBeInTheDocument();
    expect(screen.queryByText(/Sprint list/)).not.toBeInTheDocument();
  });
});
