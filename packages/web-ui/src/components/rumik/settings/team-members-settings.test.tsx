import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { expectOverlayContract } from "../../../testing";
import { TeamMembersSettings, type TeamMembersSettingsProps } from "./team-members-settings";

function members(props: Partial<TeamMembersSettingsProps> = {}) {
  const all: TeamMembersSettingsProps = {
    teamName: "Engineering",
    canRead: true,
    canManage: true,
    members: [
      { id: "m1", displayName: "Ada Lovelace", role: "lead" },
      { id: "m2", displayName: "Grace Hopper", role: "member" },
    ],
    requests: [{ id: "r1", displayName: "Alan Turing", detail: "Asked 2 days ago." }],
    candidates: [{ id: "m3", displayName: "Barbara Liskov" }],
    onRoleChange: vi.fn(),
    onRemove: vi.fn(),
    onAdd: vi.fn(),
    onDecide: vi.fn(),
    ...props,
  };
  return { props: all, ...render(<TeamMembersSettings {...all} />) };
}

describe("TeamMembersSettings", () => {
  it("keeps the keyboard contract of the Add member menu", async () => {
    members();
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/settings/team-members-settings.tsx",
      trigger: () => screen.getByRole("button", { name: "Add member" }),
      overlay: () => screen.queryByRole("menu"),
    });
  });

  it("keeps the keyboard contract of a member's action menu", async () => {
    members();
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/settings/team-members-settings.tsx",
      trigger: () => screen.getByRole("button", { name: "Actions for Grace Hopper" }),
      overlay: () => screen.queryByRole("menu"),
    });
  });

  it("changes a role and removes someone from the row", async () => {
    const user = userEvent.setup();
    const { props } = members();

    await user.click(screen.getByRole("button", { name: /Role of Grace Hopper/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Lead" }));
    expect(props.onRoleChange).toHaveBeenCalledWith("m2", "lead");

    await user.click(screen.getByRole("button", { name: "Actions for Grace Hopper" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from team" }));
    expect(props.onRemove).toHaveBeenCalledWith("m2");
  });

  it("adds a workspace member who is not in the team", async () => {
    const user = userEvent.setup();
    const { props } = members();

    await user.click(screen.getByRole("button", { name: "Add member" }));
    await user.click(await screen.findByRole("menuitem", { name: "Barbara Liskov" }));

    expect(props.onAdd).toHaveBeenCalledWith("m3");
  });

  it("approves or declines a request to join", async () => {
    const user = userEvent.setup();
    const { props } = members();

    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(props.onDecide).toHaveBeenLastCalledWith("r1", true);
    await user.click(screen.getByRole("button", { name: "Decline" }));
    expect(props.onDecide).toHaveBeenLastCalledWith("r1", false);
  });

  it("says when nobody is waiting", () => {
    members({ requests: [] });
    expect(screen.getByText("No pending requests.")).toBeInTheDocument();
  });

  it("shows a member the roster with no control and no requests", () => {
    members({ canManage: false });

    expect(screen.getByText("Grace Hopper")).toBeInTheDocument();
    expect(screen.getByText("Lead")).toBeInTheDocument();
    expect(screen.queryByText("Alan Turing")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("asks someone outside the team to join it", () => {
    members({ canRead: false, canManage: false });
    expect(screen.getByText("Join Engineering to see its members.")).toBeInTheDocument();
    expect(screen.queryByText("Ada Lovelace")).not.toBeInTheDocument();
  });
});
