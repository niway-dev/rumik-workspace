import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nRoot } from "@/app/i18n-root";
import { SettingsProvider } from "@/app/settings-context";
import { installFakeApi } from "@/test/fake-api";
import { MAC_TRAFFIC_LIGHT_INSET, WindowChrome, WindowChromeProvider } from "../window-chrome";

const native = vi.hoisted(() => ({
  mac: true,
  fullscreen: false,
  listeners: new Set<(fullscreen: boolean) => void>(),
}));
vi.mock("../native-window", () => ({
  isMac: () => native.mac,
  hideMainWindow: async () => {},
  onCloseTabRequested: () => () => {},
  onFullscreenChange: (listener: (fullscreen: boolean) => void) => {
    native.listeners.add(listener);
    listener(native.fullscreen);
    return () => native.listeners.delete(listener);
  },
}));

beforeEach(() => {
  installFakeApi();
  native.mac = true;
  native.fullscreen = false;
  native.listeners.clear();
});

const strip = () => screen.getByRole("banner");
const renderStrip = () =>
  render(
    <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
      <I18nRoot>
        <WindowChromeProvider>
          <WindowChrome />
        </WindowChromeProvider>
      </I18nRoot>
    </SettingsProvider>,
  );
const goFullscreen = (fullscreen: boolean) =>
  act(() => {
    for (const listener of native.listeners) listener(fullscreen);
  });

describe("the window chrome as a macOS overlay title bar (AC12)", () => {
  it("is a deep drag region, so the strip drags and a double click zooms", () => {
    renderStrip();
    expect(strip()).toHaveAttribute("data-tauri-drag-region", "deep");
  });

  it("keeps the Settings button a control, never the drag target", () => {
    renderStrip();
    const settings = screen.getByRole("button", { name: "Settings" });
    // `deep` makes Tauri skip buttons by tag; nothing may opt the button back into dragging.
    expect(settings.closest("[data-tauri-drag-region='false']")).toBeNull();
    expect(settings.hasAttribute("data-tauri-drag-region")).toBe(false);
  });

  it("insets the strip past the traffic lights while windowed on macOS", () => {
    renderStrip();
    expect(strip()).toHaveAttribute("data-inset", String(MAC_TRAFFIC_LIGHT_INSET));
    expect(strip().getAttribute("style")).toContain(`${MAC_TRAFFIC_LIGHT_INSET}px`);
  });

  it("drops the inset in full screen, where macOS hides the traffic lights, and restores it", () => {
    renderStrip();
    goFullscreen(true);
    expect(strip()).toHaveAttribute("data-inset", "0");
    goFullscreen(false);
    expect(strip()).toHaveAttribute("data-inset", String(MAC_TRAFFIC_LIGHT_INSET));
  });

  it("starts without an inset when the window opens in full screen", () => {
    native.fullscreen = true;
    renderStrip();
    expect(strip()).toHaveAttribute("data-inset", "0");
  });

  it("keeps Windows and Linux on the native frame: no inset, and no window listener", () => {
    native.mac = false;
    renderStrip();
    expect(strip()).toHaveAttribute("data-inset", "0");
    expect(native.listeners.size).toBe(0);
  });

  it("stops listening to the window when the strip unmounts", () => {
    const view = renderStrip();
    expect(native.listeners.size).toBe(1);
    view.unmount();
    expect(native.listeners.size).toBe(0);
  });
});
