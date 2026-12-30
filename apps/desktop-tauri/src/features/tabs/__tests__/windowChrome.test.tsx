import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nRoot } from "@/app/i18n-root";
import { SettingsProvider } from "@/app/settings-context";
import { AppShellSkeleton } from "@/features/boot/boot-splash";
import { installFakeApi } from "@/test/fake-api";
import { ChromeTabBarSlot, WindowChrome, WindowChromeProvider } from "../window-chrome";

const DEPLOYMENT = "https://acme.convex.cloud";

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
const renderStrip = (props: { deploymentUrl?: string; replaying?: boolean } = {}) =>
  render(
    <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
      <I18nRoot>
        <WindowChromeProvider>
          <WindowChrome {...props} />
        </WindowChromeProvider>
      </I18nRoot>
    </SettingsProvider>,
  );
/**
 * The strip's class list with no inset (the native frame of Windows and Linux). The inset is one
 * StyleX class, so "inset" means the list differs from this one and "no inset" means it matches.
 */
const plainClasses = () => {
  native.mac = false;
  const view = renderStrip();
  const classes = strip().className;
  view.unmount();
  native.mac = true;
  return classes;
};
const goFullscreen = (fullscreen: boolean) =>
  act(() => {
    for (const listener of native.listeners) listener(fullscreen);
  });

describe("the window chrome as a macOS overlay title bar", () => {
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
    const plain = plainClasses();
    renderStrip();
    expect(strip().className).not.toBe(plain);
  });

  it("drops the inset in full screen, where macOS hides the traffic lights, and restores it", () => {
    const plain = plainClasses();
    renderStrip();
    const inset = strip().className;
    expect(inset).not.toBe(plain);
    goFullscreen(true);
    expect(strip().className).toBe(plain);
    goFullscreen(false);
    expect(strip().className).toBe(inset);
  });

  it("starts without an inset when the window opens in full screen", () => {
    const plain = plainClasses();
    native.fullscreen = true;
    renderStrip();
    expect(strip().className).toBe(plain);
  });

  it("keeps Windows and Linux on the native frame: no drag region, no inset, no window listener", () => {
    const insetClasses = (() => {
      const view = renderStrip();
      const classes = strip().className;
      view.unmount();
      return classes;
    })();
    native.mac = false;
    renderStrip();
    expect(strip()).not.toHaveAttribute("data-tauri-drag-region");
    expect(strip().className).not.toBe(insetClasses);
    expect(native.listeners.size).toBe(0);
  });

  it("stops listening to the window when the strip unmounts", () => {
    const view = renderStrip();
    expect(native.listeners.size).toBe(1);
    view.unmount();
    expect(native.listeners.size).toBe(0);
  });
});

describe("the dev badge in the strip", () => {
  it("shows the deployment badge with the prop and without a tab bar", () => {
    renderStrip({ deploymentUrl: DEPLOYMENT });
    const badge = screen.getByText("DEV · acme");
    expect(badge).toHaveAttribute("title", DEPLOYMENT);
    expect(within(strip()).getByText("DEV · acme")).toBeInTheDocument();
  });

  it("shows no badge without the prop or with an empty strip", () => {
    renderStrip();
    expect(screen.queryByText(/^DEV/)).toBeNull();
  });

  it("keeps the badge trailing the tab bar in the strip, outside its slot", () => {
    render(
      <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
        <I18nRoot>
          <WindowChromeProvider>
            <WindowChrome deploymentUrl={DEPLOYMENT} />
            <ChromeTabBarSlot>
              <div role="tablist" aria-label="Tabs" />
            </ChromeTabBarSlot>
          </WindowChromeProvider>
        </I18nRoot>
      </SettingsProvider>,
    );
    const banner = screen.getByRole("banner");
    const tabs = within(banner).getByRole("tablist", { name: "Tabs" });
    const badge = within(banner).getByText("DEV · acme");
    expect(tabs.parentElement).not.toContainElement(badge);
    expect(tabs.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("inerts the slot and Settings button while replaying, keeping the badge and drag region", () => {
    renderStrip({ deploymentUrl: DEPLOYMENT, replaying: true });
    const banner = screen.getByRole("banner");
    expect(banner).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(within(banner).getByText("DEV · acme")).toBeInTheDocument();
    const settings = within(banner).getByRole("button", { name: "Settings" });
    expect(settings).toHaveAttribute("inert");
    const slot = banner.querySelector("header > div");
    expect(slot).toHaveAttribute("inert");
  });
});

describe("the window chrome behind the boot skeleton", () => {
  it("keeps the Settings button while the skeleton draws its placeholder tab", () => {
    render(
      <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
        <I18nRoot>
          <WindowChromeProvider>
            <WindowChrome />
            <AppShellSkeleton />
          </WindowChromeProvider>
        </I18nRoot>
      </SettingsProvider>,
    );
    // The placeholder is not a real tab bar, so Settings stays reachable without an account.
    expect(screen.getByRole("button", { name: "Settings" })).toBeInTheDocument();
  });
});
