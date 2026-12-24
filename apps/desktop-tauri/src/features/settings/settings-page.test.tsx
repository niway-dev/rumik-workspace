import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { agentsUrlOf, preferencesUrlOf } from "./agents-url";
import { SettingsPage } from "./settings-page";

describe("SettingsPage", () => {
  beforeEach(() => {
    installFakeApi();
  });

  it("has no axe violations", async () => {
    renderWithProviders(<SettingsPage />, { locale: "en", theme: "dark" });
    await expectNoAxeViolations(document.body);
  });

  it("shows the persisted preferences as the selected options", () => {
    renderWithProviders(<SettingsPage />, { locale: "es", theme: "dark" });

    expect(screen.getByLabelText("Idioma")).toHaveValue("es");
    expect(screen.getByLabelText("Tema")).toHaveValue("dark");
  });

  /**
   * The whole point of routing the locale through the Rust core: switching it
   * here has to re-render the UI in the new language, not just persist a value.
   */
  it("re-renders in the new language when the locale changes", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SettingsPage />);

    await user.selectOptions(screen.getByLabelText("Language"), "es");

    expect(await screen.findByLabelText("Idioma")).toBeInTheDocument();
  });

  it("persists a theme change through the bridge", async () => {
    const user = userEvent.setup();
    const state = installFakeApi();
    renderWithProviders(<SettingsPage />);

    await user.selectOptions(screen.getByLabelText("Theme"), "dark");

    expect(state.settings.theme).toBe("dark");
  });

  it("shows the web's Agents URL with a copy button, and nothing without a workspace", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const url = "https://web.example/w/acme/settings/agents";
    const { unmount } = renderWithProviders(<SettingsPage agentsUrl={url} />);

    expect(screen.getByText("Agents and keys")).toBeInTheDocument();
    expect(screen.getByText(url)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(url);

    unmount();
    renderWithProviders(<SettingsPage />);
    expect(screen.queryByText("Agents and keys")).not.toBeInTheDocument();
  });
});

describe("agentsUrlOf", () => {
  it("joins the web root and the slug, and falls back to the root without one", () => {
    expect(agentsUrlOf("https://web.example/", "acme")).toBe(
      "https://web.example/w/acme/settings/agents",
    );
    expect(agentsUrlOf("https://web.example", null)).toBe("https://web.example");
  });
});

describe("preferencesUrlOf", () => {
  it("points at the web's Preferences page, or at the web root without a workspace", () => {
    expect(preferencesUrlOf("https://web.example/", "acme")).toBe(
      "https://web.example/w/acme/preferences",
    );
    expect(preferencesUrlOf("https://web.example", null)).toBe("https://web.example");
  });
});
