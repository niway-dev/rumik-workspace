import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appError } from "@rumik/convex-api/convex/lib/errors";

const { updateWorkspace, toastSuccess, toastError } = vi.hoisted(() => ({
  updateWorkspace: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("convex/react", () => ({ useMutation: () => updateWorkspace }));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

import { GeneralSettingsForm } from "../workspace-settings/general-settings-form";

const baseWorkspace = {
  name: "Acme Core",
  slug: "acme-core",
  timezone: "UTC",
};

const nameField = () => screen.getByRole("textbox", { name: "Name" });
const save = () => screen.queryByRole("button", { name: "Save" });

beforeEach(() => {
  updateWorkspace.mockReset();
  updateWorkspace.mockResolvedValue(null);
  toastSuccess.mockReset();
  toastError.mockReset();
});

describe("GeneralSettingsForm", () => {
  it("has no axe violations", async () => {
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);
    await expectNoAxeViolations(document.body);
  });

  it("offers Save only while the name differs, and sends the trimmed name", async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);
    expect(save()).not.toBeInTheDocument();

    await user.clear(nameField());
    await user.type(nameField(), "Acme Engineering  ");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateWorkspace).toHaveBeenCalledWith({
        workspaceId: "w1",
        name: "Acme Engineering",
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Workspace settings saved");
    await waitFor(() => expect(save()).not.toBeInTheDocument());
  });

  it("saves with Enter and restores the stored name with Escape", async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);

    await user.type(nameField(), " Two");
    await user.keyboard("{Escape}");
    expect(nameField()).toHaveValue("Acme Core");
    expect(updateWorkspace).not.toHaveBeenCalled();

    await user.type(nameField(), " Three{Enter}");
    await waitFor(() =>
      expect(updateWorkspace).toHaveBeenCalledWith({
        workspaceId: "w1",
        name: "Acme Core Three",
      }),
    );
  });

  it("refuses an empty name", async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);

    await user.clear(nameField());
    expect(screen.getByRole("alert")).toHaveTextContent("Workspace name is required.");
    await user.keyboard("{Enter}");
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  it("saves a picked time zone at once, and nothing else", async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);
    await user.type(nameField(), " unsaved");

    const timezone = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(timezone);
    await user.type(timezone, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));

    await waitFor(() =>
      expect(updateWorkspace).toHaveBeenCalledWith({
        workspaceId: "w1",
        timezone: "America/Lima",
      }),
    );
    expect(updateWorkspace).toHaveBeenCalledTimes(1);
    expect(nameField()).toHaveValue("Acme Core unsaved");
  });

  it("surfaces backend validation errors inline on the failing field", async () => {
    const user = userEvent.setup();
    updateWorkspace.mockRejectedValue(
      appError("VALIDATION", "name must be 1 to 80 characters", { field: "name" }),
    );
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);

    await user.type(nameField(), " Renamed{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("name must be 1 to 80 characters");
    expect(nameField()).toHaveValue("Acme Core Renamed");
  });

  it.each([
    ["no field", new Error("Network down")],
    ["another field", appError("VALIDATION", "Unknown time zone", { field: "timezone" })],
  ])("only toasts a failed rename that names %s", async (_, failure) => {
    const user = userEvent.setup();
    updateWorkspace.mockRejectedValue(failure);
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);

    await user.type(nameField(), " Renamed{Enter}");

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(nameField()).toHaveValue("Acme Core Renamed");
  });

  it("only toasts a time zone failure that names no field", async () => {
    const user = userEvent.setup();
    updateWorkspace.mockRejectedValue(new Error("Network down"));
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);

    const timezone = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(timezone);
    await user.type(timezone, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows members the values and no fields", () => {
    render(<GeneralSettingsForm workspaceId="w1" canEdit={false} workspace={baseWorkspace} />);

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText("Acme Core")).toBeInTheDocument();
    expect(screen.getByText("/w/acme-core")).toBeInTheDocument();
    expect(screen.getByText("UTC")).toBeInTheDocument();
  });

  it("follows another admin's rename in a field you have not touched", () => {
    const { rerender } = render(
      <GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />,
    );
    rerender(
      <GeneralSettingsForm
        workspaceId="w1"
        canEdit
        workspace={{ ...baseWorkspace, name: "Renamed By Other Admin" }}
      />,
    );
    expect(nameField()).toHaveValue("Renamed By Other Admin");
    expect(save()).not.toBeInTheDocument();
  });
});
