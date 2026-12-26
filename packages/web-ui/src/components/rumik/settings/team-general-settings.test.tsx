import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TeamGeneralSettings, type TeamGeneralSettingsProps } from "./team-general-settings";

function general(props: Partial<TeamGeneralSettingsProps> = {}) {
  const all: TeamGeneralSettingsProps = {
    teamName: "Engineering",
    teamKey: "ENG",
    description: "Builds the product",
    timezone: null,
    workspaceTimezone: "America/Bogota",
    deviceZone: "America/Bogota",
    canRead: true,
    canManage: true,
    onSaveName: vi.fn(async () => null),
    onSaveKey: vi.fn(async () => null),
    onSaveDescription: vi.fn(async () => null),
    onZoneChange: vi.fn(),
    ...props,
  };
  return { props: all, ...render(<TeamGeneralSettings {...all} />) };
}

const name = () => screen.getByRole("textbox", { name: "Name" });
const save = () => screen.queryByRole("button", { name: "Save" });

describe("TeamGeneralSettings", () => {
  it("shows Save only while a field is dirty, and Enter saves", async () => {
    const user = userEvent.setup();
    const { props } = general();
    expect(save()).not.toBeInTheDocument();

    await user.type(name(), "!");
    expect(save()).toBeInTheDocument();
    await user.keyboard("{Enter}");

    expect(props.onSaveName).toHaveBeenCalledWith("Engineering!");
  });

  it("restores the stored value on Escape", async () => {
    const user = userEvent.setup();
    const { props } = general();

    await user.type(name(), "x{Escape}");

    expect(name()).toHaveValue("Engineering");
    expect(save()).not.toBeInTheDocument();
    expect(props.onSaveName).not.toHaveBeenCalled();
  });

  it("writes the key in capitals and shows what the server refused", async () => {
    const user = userEvent.setup();
    const onSaveKey = vi.fn(async () => "That key is taken");
    general({ onSaveKey });
    const key = screen.getByRole("textbox", { name: "Key" });

    await user.clear(key);
    await user.type(key, "ops{Enter}");

    expect(onSaveKey).toHaveBeenCalledWith("OPS");
    expect(await screen.findByRole("alert")).toHaveTextContent("That key is taken");
    expect(key).toHaveValue("OPS");
  });

  it("saves a picked zone at once", async () => {
    const user = userEvent.setup();
    const { props } = general();
    expect(screen.getByText("Follows the workspace's zone: America/Bogota")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Use the workspace's zone" }),
    ).not.toBeInTheDocument();

    const picker = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(picker);
    await user.type(picker, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));

    expect(props.onZoneChange).toHaveBeenCalledWith("America/Lima");
  });

  it("puts the team back on the workspace's zone", async () => {
    const user = userEvent.setup();
    const { props } = general({ timezone: "America/Lima" });

    await user.click(screen.getByRole("button", { name: "Use the workspace's zone" }));

    expect(props.onZoneChange).toHaveBeenCalledWith(null);
  });

  it("shows a member the values and no control", () => {
    general({ canManage: false, description: "" });

    expect(screen.getByText("Engineering")).toBeInTheDocument();
    expect(screen.getByText("No description")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("asks someone outside the team to join it", () => {
    general({ canRead: false, canManage: false });

    expect(screen.getByText("Join Engineering to see its settings.")).toBeInTheDocument();
    expect(screen.queryByText("ENG")).not.toBeInTheDocument();
  });
});
