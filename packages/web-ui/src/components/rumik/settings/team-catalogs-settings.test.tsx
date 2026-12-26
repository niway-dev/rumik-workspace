import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { expectOverlayContract } from "../../../testing";
import { TeamLabelsSettings, type TeamLabelsSettingsProps } from "./team-labels-settings";
import { TeamProjectsSettings } from "./team-projects-settings";
import { TeamStatusesSettings } from "./team-statuses-settings";

const access = { teamName: "Engineering", canRead: true, canManage: true };
const statuses = [
  { id: "s1", name: "Todo", category: "unstarted" as const, position: 0 },
  { id: "s2", name: "Done", category: "completed" as const, position: 1 },
];
const projects = [{ id: "p1", name: "Roadmap" }];

function labels(props: Partial<TeamLabelsSettingsProps> = {}) {
  const all: TeamLabelsSettingsProps = {
    ...access,
    labels: [{ id: "l1", name: "Bug", color: "#ef4444" }],
    onCreate: vi.fn(async () => true),
    onUpdate: vi.fn(async () => true),
    ...props,
  };
  return { props: all, ...render(<TeamLabelsSettings {...all} />) };
}

describe("team catalog settings", () => {
  it("keeps the keyboard contract of a row's action menu", async () => {
    labels();
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/settings/row-menu.tsx",
      trigger: () => screen.getByRole("button", { name: "Actions for Bug" }),
      overlay: () => screen.queryByRole("menu"),
    });
  });

  it("keeps the keyboard contract of the dialog", async () => {
    labels();
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/settings/settings-dialog.tsx",
      trigger: () => screen.getByRole("button", { name: "New label" }),
      overlay: () => screen.queryByRole("dialog"),
      modal: true,
    });
  });

  it("offers preset swatches and takes any six-digit color", async () => {
    const user = userEvent.setup();
    const { props } = labels();

    await user.click(screen.getByRole("button", { name: "New label" }));
    await user.type(screen.getByLabelText("Name"), "Urgent");
    await user.click(screen.getByRole("radio", { name: "Blue" }));
    expect(screen.getByLabelText("Hex code")).toHaveValue("#3b82f6");

    await user.clear(screen.getByLabelText("Hex code"));
    await user.type(screen.getByLabelText("Hex code"), "#12");
    expect(screen.getByText("Use six hex digits, such as 1f6feb.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add label" })).toBeDisabled();

    await user.clear(screen.getByLabelText("Hex code"));
    await user.type(screen.getByLabelText("Hex code"), "1F6FEB{Enter}");
    expect(props.onCreate).toHaveBeenCalledWith("Urgent", "#1F6FEB");
  });

  it("sends only the color when only the color changed", async () => {
    const user = userEvent.setup();
    const { props } = labels();

    await user.click(screen.getByRole("button", { name: "Actions for Bug" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    await user.click(screen.getByRole("radio", { name: "Green" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(props.onUpdate).toHaveBeenCalledWith("l1", { color: "#22c55e" });
  });

  it("lists statuses by position and stops moving them at the ends", () => {
    render(
      <TeamStatusesSettings
        {...access}
        statuses={[...statuses].reverse()}
        onCreate={vi.fn()}
        onRename={vi.fn()}
        onMove={vi.fn()}
      />,
    );
    expect(screen.getAllByText(/^(Todo|Done)$/).map((node) => node.textContent)).toEqual([
      "Todo",
      "Done",
    ]);
    expect(screen.getByRole("button", { name: "Move Todo up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Done down" })).toBeDisabled();
  });

  it("creates a project with a chosen icon and color, starting from a cube", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => true);
    render(
      <TeamProjectsSettings {...access} projects={[]} onCreate={onCreate} onUpdate={vi.fn()} />,
    );
    await user.click(screen.getByRole("button", { name: "New project" }));
    expect(screen.getByRole("radio", { name: "Cube" })).toBeChecked();
    await user.type(screen.getByLabelText("Name"), "Launch");
    await user.click(screen.getByRole("radio", { name: "Rocket" }));
    await user.click(screen.getByRole("radio", { name: "Blue" }));
    await user.click(screen.getByRole("button", { name: "Add project" }));
    expect(onCreate).toHaveBeenCalledWith({ name: "Launch", icon: "rocket", color: "#3b82f6" });
  });

  it("sends only what changed, so a rename keeps an automatic color automatic", async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn(async () => true);
    render(
      <TeamProjectsSettings
        {...access}
        projects={projects}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
      />,
    );
    const edit = async () => {
      await user.click(screen.getByRole("button", { name: "Actions for Roadmap" }));
      await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    };
    await edit();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(screen.getByLabelText("Name"), " 2");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onUpdate).toHaveBeenLastCalledWith("p1", { name: "Roadmap 2" });

    await edit();
    await user.click(screen.getByRole("radio", { name: "Book" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onUpdate).toHaveBeenLastCalledWith("p1", { icon: "book" });
  });

  it("shows a member every value with no control", () => {
    render(
      <>
        <TeamStatusesSettings
          {...access}
          canManage={false}
          statuses={statuses}
          onCreate={vi.fn()}
          onRename={vi.fn()}
          onMove={vi.fn()}
        />
        <TeamLabelsSettings
          {...access}
          canManage={false}
          labels={[{ id: "l1", name: "Bug", color: "#ef4444" }]}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
        />
        <TeamProjectsSettings
          {...access}
          canManage={false}
          projects={projects}
          onCreate={vi.fn()}
          onUpdate={vi.fn()}
        />
      </>,
    );
    expect(screen.getByText("Todo")).toBeInTheDocument();
    expect(screen.getByText("Bug")).toBeInTheDocument();
    expect(screen.getByText("Roadmap")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("asks someone outside the team to join it", () => {
    labels({ canRead: false, canManage: false });
    expect(screen.getByText("Join Engineering to see its labels.")).toBeInTheDocument();
    expect(screen.queryByText("Bug")).not.toBeInTheDocument();
  });
});
