import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  WorkspaceGeneralSettings,
  type WorkspaceGeneralSettingsProps,
} from "./workspace-general-settings";

function general(props: Partial<WorkspaceGeneralSettingsProps> = {}) {
  const all: WorkspaceGeneralSettingsProps = {
    name: "Acme",
    slug: "acme",
    timezone: "America/Lima",
    deviceZone: "UTC",
    canEdit: true,
    onSaveName: vi.fn(async () => null),
    onSaveTimeZone: vi.fn(async () => null),
    ...props,
  };
  return { props: all, ...render(<WorkspaceGeneralSettings {...all} />) };
}

const zoneField = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Time zone" });

async function pickZone(user: ReturnType<typeof userEvent.setup>, query: string, option: RegExp) {
  await user.clear(zoneField());
  await user.type(zoneField(), query);
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("WorkspaceGeneralSettings", () => {
  it("keeps the typed name and shows nothing when the app already reported the failure", async () => {
    const user = userEvent.setup();
    general({ onSaveName: vi.fn(async () => false as const) });

    const name = screen.getByRole("textbox", { name: "Name" });
    await user.type(name, " Labs{Enter}");

    expect(name).toHaveValue("Acme Labs");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("ignores how an older time zone save ends", async () => {
    const user = userEvent.setup();
    const settle: ((refused: string | null) => void)[] = [];
    general({
      onSaveTimeZone: vi.fn(
        () => new Promise<string | null>((resolve) => void settle.push(resolve)),
      ),
    });

    await pickZone(user, "tokyo", /Japan Standard Time/);
    await pickZone(user, "dubai", /Gulf Standard Time/);
    await act(async () => settle[0]?.("The first zone was refused"));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(zoneField().value).toContain("Gulf");

    await act(async () => settle[1]?.("The second zone was refused"));
    expect(screen.getByRole("alert")).toHaveTextContent("The second zone was refused");
  });

  it("sends the stored zone again when it is picked over a save in flight", async () => {
    const user = userEvent.setup();
    const { props } = general({
      onSaveTimeZone: vi.fn(() => new Promise<string | null>(() => {})),
    });

    await pickZone(user, "tokyo", /Japan Standard Time/);
    await pickZone(user, "lima", /Peru Standard Time/);

    expect(props.onSaveTimeZone).toHaveBeenLastCalledWith("America/Lima");
  });
});
