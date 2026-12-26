import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { SignedOutSettings } from "./signed-out-settings";

// No sync provider and no mock of one: a page that read the replica here would throw.
vi.mock("./shortcuts-settings-card", () => ({ ShortcutsSettingsCard: () => <p>global keys</p> }));
vi.mock("./dictation-settings-card", () => ({ DictationSettingsCard: () => <p>dictation</p> }));
vi.mock("./ai-providers-card", () => ({ AiProvidersCard: () => <p>providers</p> }));
vi.mock("./ade-settings-card", () => ({ AdeSettingsCard: () => <p>claude binary</p> }));

const sidebar = () => screen.getByRole("navigation", { name: /Settings|Ajustes/ });

describe("Settings signed out", () => {
  beforeEach(() => {
    installFakeApi();
  });

  it("has no axe violations", async () => {
    renderWithProviders(<SignedOutSettings />, { locale: "en", theme: "dark" });
    await expectNoAxeViolations(document.body);
  });

  it("lists only the pages of this computer, and no synced dates", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SignedOutSettings />);

    const nav = within(sidebar());
    for (const name of ["Preferences", "Keyboard shortcuts", "Notes", "AI"]) {
      expect(nav.getByText(name)).toBeInTheDocument();
    }
    for (const name of ["Docs", "Issues", "Members", "Connected accounts"]) {
      expect(nav.queryByText(name)).not.toBeInTheDocument();
    }
    expect(screen.queryByRole("heading", { name: "Dates" })).not.toBeInTheDocument();

    await user.click(nav.getByText("AI"));
    expect(screen.getByText("providers")).toBeInTheDocument();
    expect(screen.getByText("claude binary")).toBeInTheDocument();
    await user.click(nav.getByText("Notes"));
    expect(screen.getByText("dictation")).toBeInTheDocument();
    await user.click(nav.getByText("Keyboard shortcuts"));
    expect(screen.getByText("global keys")).toBeInTheDocument();
  });

  it("speaks Spanish in the sidebar and the page", () => {
    renderWithProviders(<SignedOutSettings />, { locale: "es", theme: "dark" });

    expect(screen.getByRole("radiogroup", { name: "Tema" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Idioma: Español" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Buscar ajustes" })).toBeInTheDocument();
    expect(within(sidebar()).getByText("Atajos de teclado")).toBeInTheDocument();
  });

  /**
   * The whole point of routing the locale through the Rust core: switching it
   * here has to re-render the UI in the new language, not just persist a value.
   */
  it("re-renders in the new language when the locale changes", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SignedOutSettings />);

    await user.click(screen.getByRole("button", { name: "Language: English" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Spanish" }));

    expect(await screen.findByRole("radiogroup", { name: "Tema" })).toBeInTheDocument();
  });

  it("persists a theme change through the bridge", async () => {
    const user = userEvent.setup();
    const state = installFakeApi();
    renderWithProviders(<SignedOutSettings />);

    await user.click(screen.getByRole("radio", { name: "Dark" }));

    expect(state.settings.theme).toBe("dark");
  });

  it("opens the page of a search result and takes the reader to the row", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SignedOutSettings />);

    await user.type(screen.getByRole("combobox", { name: "Search settings" }), "language");
    await user.click(await screen.findByRole("option", { name: /Language/ }));

    const row = document.querySelector('[data-setting-id="language"]');
    expect(row).toContainElement(document.activeElement as HTMLElement);
  });
});
