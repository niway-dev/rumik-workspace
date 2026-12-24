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
  issuePrefix: "ACM",
  timezone: "UTC",
  branchNameTemplate: null as string | null,
};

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

  it("submits changed name, timezone, and branchNameTemplate via updateWorkspace", async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);

    const saveBtn = screen.getByRole("button", { name: "Save changes" });
    expect(saveBtn).toBeDisabled();

    const nameInput = screen.getByLabelText("Workspace name");
    await user.clear(nameInput);
    await user.type(nameInput, "Acme Engineering");

    const timezone = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(timezone);
    await user.type(timezone, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));

    const templateInput = screen.getByLabelText("Branch name template");
    await user.type(templateInput, "{{team}/{{KEY}-{{slug}");

    expect(screen.getByText("core/ACM-42-add-workspace-settings")).toBeInTheDocument();
    expect(saveBtn).toBeEnabled();

    await user.click(saveBtn);

    await waitFor(() =>
      expect(updateWorkspace).toHaveBeenCalledWith({
        workspaceId: "w1",
        name: "Acme Engineering",
        timezone: "America/Lima",
        branchNameTemplate: "{team}/{KEY}-{slug}",
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Workspace settings saved");
  });

  it("validates branchNameTemplate client-side matching backend rules and blocks invalid save", async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);

    const templateInput = screen.getByLabelText("Branch name template");
    await user.type(templateInput, "feat/{{slug}");

    expect(screen.getByRole("alert")).toHaveTextContent(/must include \{key\} or \{KEY\}/i);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  it("resets custom branchNameTemplate back to default (null)", async () => {
    const user = userEvent.setup();
    render(
      <GeneralSettingsForm
        workspaceId="w1"
        canEdit
        workspace={{ ...baseWorkspace, branchNameTemplate: "{team}/{key}-{slug}" }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Reset to default" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(updateWorkspace).toHaveBeenCalledWith({
        workspaceId: "w1",
        branchNameTemplate: null,
      }),
    );
  });

  it("surfaces backend validation errors inline on the failing field", async () => {
    const user = userEvent.setup();
    updateWorkspace.mockRejectedValue(
      appError("VALIDATION", "timezone is not a known time zone", { field: "timezone" }),
    );
    render(<GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />);

    const nameInput = screen.getByLabelText("Workspace name");
    await user.clear(nameInput);
    await user.type(nameInput, "Acme Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("timezone is not a known time zone");
  });

  it("shows a read-only summary for non-admin members", () => {
    render(<GeneralSettingsForm workspaceId="w1" canEdit={false} workspace={baseWorkspace} />);

    expect(
      screen.getByText(/Only workspace owners and admins can edit workspace settings/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.getByText("Acme Core")).toBeInTheDocument();
  });

  it("does not overwrite a concurrent rename from another admin when saving only branchNameTemplate", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <GeneralSettingsForm workspaceId="w1" canEdit workspace={baseWorkspace} />,
    );

    rerender(
      <GeneralSettingsForm
        workspaceId="w1"
        canEdit
        workspace={{ ...baseWorkspace, name: "Acme Renamed By Other Admin" }}
      />,
    );

    const templateInput = screen.getByLabelText("Branch name template");
    await user.type(templateInput, "{{team}/{{key}-{{slug}");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(updateWorkspace).toHaveBeenCalledWith({
        workspaceId: "w1",
        branchNameTemplate: "{team}/{key}-{slug}",
      }),
    );
  });
});
