import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChromeTabBarSlot } from "@/features/tabs/window-chrome";
import { installFakeApi } from "@/test/fake-api";
import { SettingsProvider } from "../settings-context";
import { I18nRoot } from "../i18n-root";
import { App } from "../app";

const native = vi.hoisted(() => ({
  hide: vi.fn(async () => {}),
  closeListeners: new Set<() => void>(),
}));
vi.mock("@/features/tabs/native-window", () => ({
  isMac: () => true,
  onFullscreenChange: () => () => {},
  hideMainWindow: native.hide,
  onCloseTabRequested: (listener: () => void) => {
    native.closeListeners.add(listener);
    return () => native.closeListeners.delete(listener);
  },
}));
const gate = vi.hoisted(() => ({ mounts: 0, unmounts: 0, signedIn: false }));
vi.mock("@/features/account/account-gate", () => ({
  AccountGate: () => {
    useEffect(() => {
      gate.mounts += 1;
      return () => {
        gate.unmounts += 1;
      };
    }, []);
    const [signedIn, setSignedIn] = useState(gate.signedIn);
    return (
      <>
        <p>gate area</p>
        <button type="button" onClick={() => setSignedIn(true)}>
          sign in
        </button>
        {signedIn ? (
          <ChromeTabBarSlot>
            <div role="tablist" aria-label="Workspace tabs" />
          </ChromeTabBarSlot>
        ) : null}
      </>
    );
  },
}));
vi.mock("@/features/account/use-google-enabled", () => ({ useGoogleEnabled: () => false }));
vi.mock("@/features/settings/settings-page", () => ({ SettingsPage: () => <p>settings area</p> }));

beforeEach(() => {
  installFakeApi();
  gate.mounts = 0;
  gate.unmounts = 0;
  gate.signedIn = false;
  native.hide.mockClear();
  native.closeListeners.clear();
});

const renderApp = () =>
  render(
    <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
      <I18nRoot>
        <App />
      </I18nRoot>
    </SettingsProvider>,
  );

describe("window chrome", () => {
  it("is always there, above whatever the account gate shows, and has no Issues / Settings header", () => {
    renderApp();
    const chrome = screen.getByRole("banner");
    expect(within(chrome).getByRole("button", { name: "Settings" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Issues" })).not.toBeInTheDocument();
    expect(screen.getByText("gate area")).toBeVisible();
    expect(chrome.compareDocumentPosition(screen.getByText("gate area"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("opens Settings signed out from the strip, keeps the gate mounted, and closes it again", async () => {
    const user = userEvent.setup();
    renderApp();
    const button = within(screen.getByRole("banner")).getByRole("button", { name: "Settings" });
    expect(button).toHaveAttribute("aria-pressed", "false");

    await user.click(button);
    expect(screen.getByText("settings area")).toBeVisible();
    expect(screen.getByText("gate area")).not.toBeVisible();
    expect(button).toHaveAttribute("aria-pressed", "true");

    await user.click(button);
    expect(screen.queryByText("settings area")).not.toBeInTheDocument();
    expect(screen.getByText("gate area")).toBeVisible();
    // The sign-in screen (or the splash) never remounted, so what was typed there survives.
    expect(gate).toMatchObject({ mounts: 1, unmounts: 0 });
  });

  it("hands the strip to the tab bar once signed in: no Settings button, no brand", async () => {
    gate.signedIn = true;
    renderApp();
    const chrome = screen.getByRole("banner");
    expect(await within(chrome).findByRole("tablist", { name: "Workspace tabs" })).toBeVisible();
    expect(within(chrome).queryByRole("button", { name: "Settings" })).not.toBeInTheDocument();
    expect(within(chrome).queryByRole("heading")).not.toBeInTheDocument();
  });

  it("drops a Settings request made signed out as soon as the tab bar appears", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(within(screen.getByRole("banner")).getByRole("button", { name: "Settings" }));
    expect(screen.getByText("settings area")).toBeVisible();

    // The gate turns out to show a signed-in shell: Settings is a tab from now on.
    fireEvent.click(screen.getByText("sign in", { selector: "button" }));
    expect(await screen.findByRole("tablist", { name: "Workspace tabs" })).toBeVisible();
    expect(screen.queryByText("settings area")).not.toBeInTheDocument();
    expect(screen.getByText("gate area")).toBeVisible();
  });

  describe("Cmd+W without a tab bar (macOS menu)", () => {
    const closeTab = () => act(() => native.closeListeners.forEach((listener) => listener()));

    it("hides the window to the tray, as the default menu's Close did", () => {
      renderApp();
      closeTab();
      expect(native.hide).toHaveBeenCalledTimes(1);
    });

    it("leaves a signed-in tab bar to the shell, and a dialog to itself", async () => {
      gate.signedIn = true;
      renderApp();
      await screen.findByRole("tablist", { name: "Workspace tabs" });
      closeTab();
      expect(native.hide).not.toHaveBeenCalled();
    });

    it("does nothing while a dialog is open", () => {
      renderApp();
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      document.body.append(dialog);
      closeTab();
      dialog.remove();
      expect(native.hide).not.toHaveBeenCalled();
    });
  });

  describe("Ctrl+, signed out", () => {
    const chord = () => fireEvent.keyDown(window, { key: ",", metaKey: true });

    it("toggles the strip's Settings, like its button", async () => {
      renderApp();
      chord();
      expect(await screen.findByText("settings area")).toBeVisible();
      chord();
      expect(screen.queryByText("settings area")).not.toBeInTheDocument();
    });

    it("does nothing once a tab bar is there: the shell opens Settings as a tab", async () => {
      gate.signedIn = true;
      renderApp();
      await screen.findByRole("tablist", { name: "Workspace tabs" });
      chord();
      expect(screen.queryByText("settings area")).not.toBeInTheDocument();
    });

    it("does nothing while a dialog is open", () => {
      renderApp();
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      document.body.append(dialog);
      chord();
      dialog.remove();
      expect(screen.queryByText("settings area")).not.toBeInTheDocument();
    });
  });
});
