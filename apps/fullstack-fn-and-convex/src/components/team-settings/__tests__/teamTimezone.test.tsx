import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { updateTeam, toastSuccess, toastError } = vi.hoisted(() => ({
  updateTeam: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("convex/react", () => ({ useMutation: () => updateTeam }));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

import { TeamTimezone } from "../team-timezone";

const base = {
  workspaceId: "w1",
  teamId: "t1",
  workspaceTimezone: "America/Bogota",
};

beforeEach(() => {
  updateTeam.mockReset();
  updateTeam.mockResolvedValue(null);
  toastSuccess.mockReset();
  toastError.mockReset();
});

describe("TeamTimezone", () => {
  it("shows the inherited workspace timezone when the team has none", () => {
    render(<TeamTimezone {...base} timezone={null} />);

    expect(screen.getByText("Inherit workspace timezone (America/Bogota)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Inherit workspace timezone" })).toBeDisabled();
  });

  it("shows the team's own zone and saves a newly picked IANA zone", async () => {
    const user = userEvent.setup();
    render(<TeamTimezone {...base} timezone={null} />);

    const picker = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(picker);
    await user.type(picker, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));

    expect(screen.getByText("America/Lima")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateTeam).toHaveBeenCalledWith({
        workspaceId: "w1",
        teamId: "t1",
        timezone: "America/Lima",
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Time zone updated");
  });

  it("keeps an active draft when another lead's live timezone arrives", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TeamTimezone {...base} timezone={null} />);

    const picker = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(picker);
    await user.type(picker, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));
    expect(screen.getByText("America/Lima")).toBeInTheDocument();

    rerender(<TeamTimezone {...base} timezone="Europe/Madrid" />);

    expect(screen.getByText("America/Lima")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() =>
      expect(updateTeam).toHaveBeenCalledWith({
        workspaceId: "w1",
        teamId: "t1",
        timezone: "America/Lima",
      }),
    );
  });

  it("resets an explicit zone back to inherit with timezone: null", async () => {
    const user = userEvent.setup();
    render(<TeamTimezone {...base} timezone="America/Lima" />);

    expect(screen.getByText("America/Lima")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Inherit workspace timezone" }));

    expect(screen.getByText("Inherit workspace timezone (America/Bogota)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateTeam).toHaveBeenCalledWith({
        workspaceId: "w1",
        teamId: "t1",
        timezone: null,
      }),
    );
  });
});
