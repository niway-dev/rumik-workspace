import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { ZonePicker } from "./zone-picker";

const setup = (onChange = vi.fn(), value?: string) => {
  installFakeApi();
  return renderWithProviders(
    <ZonePicker
      value={value}
      workspaceZone="America/Lima"
      deviceZone="Europe/Madrid"
      onChange={onChange}
    />,
  );
};

const input = () => screen.getByRole("combobox", { name: "Time zone" });

describe("ZonePicker", () => {
  it("keeps the keyboard contract of its list", async () => {
    setup();
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/settings/zone-picker.tsx",
      trigger: input,
      overlay: () => screen.queryByRole("listbox"),
      open: (user) => user.keyboard("{ArrowDown}"),
      typesInTrigger: true,
    });
  });

  it("stores nothing when the member goes back to the workspace zone", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    setup(onChange, "Europe/Madrid");
    await user.click(input());
    await user.keyboard("{ArrowDown}");
    await user.click(await screen.findByRole("option", { name: "Workspace zone (America/Lima)" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("stores the zone itself for this device's zone", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    setup(onChange);
    await user.click(input());
    await user.keyboard("{ArrowDown}");
    await user.click(
      await screen.findByRole("option", { name: "This device’s zone (Europe/Madrid)" }),
    );
    expect(onChange).toHaveBeenLastCalledWith("Europe/Madrid");
  });
});
