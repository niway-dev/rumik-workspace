import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { AdeSettingsCard } from "./ade-settings-card";

const off = { preset: null, binaryPath: null } as const;

describe("AdeSettingsCard", () => {
  it("saves the claude preset with the path the member typed", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const api = {
      get: vi.fn(async () => off),
      set: vi.fn(async (preset: "claude" | null, binaryPath: string | null) => ({
        preset,
        binaryPath,
      })),
    };
    renderWithProviders(<AdeSettingsCard api={api} />);
    expect(await screen.findByText("Resolve with Claude is off.")).toBeInTheDocument();
    // Save shows only once something is typed.
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Claude binary"), "/usr/local/bin/claude");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(api.set).toHaveBeenCalledWith("claude", "/usr/local/bin/claude");
    expect(await screen.findByText("Resolve with Claude is on.")).toBeInTheDocument();
  });

  it("shows the refusal of the Rust core and turns the preset off", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const api = {
      get: vi.fn(async () => ({ preset: "claude", binaryPath: "/bin/claude" }) as const),
      set: vi.fn(async (preset: "claude" | null) => {
        if (preset === "claude") throw "The binary must be named claude.";
        return off;
      }),
    };
    renderWithProviders(<AdeSettingsCard api={api} />);
    await waitFor(() => expect(screen.getByLabelText("Claude binary")).toHaveValue("/bin/claude"));
    await user.type(screen.getByLabelText("Claude binary"), "-beta{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("The binary must be named claude.");
    // The refused path stays in the field, to be corrected.
    expect(screen.getByLabelText("Claude binary")).toHaveValue("/bin/claude-beta");
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    expect(await screen.findByText("Resolve with Claude is off.")).toBeInTheDocument();
  });
});
