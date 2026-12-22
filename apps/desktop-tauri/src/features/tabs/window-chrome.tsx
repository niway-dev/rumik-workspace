import * as stylex from "@stylexjs/stylex";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { isMac, onFullscreenChange } from "./native-window";
import { useTranslations } from "@rumik/i18n";
import { RumikMark } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";

/**
 * Room the macOS overlay title bar leaves for the traffic lights (close, minimize, zoom), which
 * Tauri draws over the strip's start. Zero on Windows and Linux (their native frame sits above the
 * renderer) and in macOS full screen (the lights are hidden, so the room would be a dead gap).
 */
export const MAC_TRAFFIC_LIGHT_INSET = 78; // StyleX inlines it into `startForTrafficLights` at build time.

const styles = stylex.create({
  chrome: {
    alignItems: "center",
    backgroundColor: v5.chrome,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "0 0 auto",
    fontFamily: v5.fontUi,
    gap: "12px",
    height: "40px",
    minWidth: 0,
    paddingInlineEnd: "12px",
  },
  /** The strip's start padding: the resting 12 px, or the room the macOS traffic lights take. */
  start: { paddingInlineStart: "12px" },
  startForTrafficLights: { paddingInlineStart: `${MAC_TRAFFIC_LIGHT_INSET}px` },
  slot: {
    alignItems: "center",
    display: "flex",
    flex: "1 1 0",
    gap: "4px",
    height: "100%",
    minWidth: 0,
  },
  brand: { fontSize: "13px", fontWeight: 600, letterSpacing: "-0.01em", margin: 0 },
  spacer: { flex: "1 1 auto" },
  mark: { display: "inline-flex", flexShrink: 0, marginInlineStart: "4px" },
  separator: {
    backgroundColor: v5.line2,
    flexShrink: 0,
    height: "16px",
    marginInline: "2px",
    width: "1px",
  },
  settingsOn: { borderColor: v5.line2, color: v5.ink },
  settings: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: "transparent",
    borderRadius: "7px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "default",
    font: "inherit",
    fontSize: "12.5px",
    height: "28px",
    outlineColor: { ":focus-visible": "currentcolor", default: "transparent" },
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    paddingInline: "10px",
  },
});

/** The Rumik mark beside the workspace switcher: the app's brand, never part of the button. */
export function ChromeBrandMark() {
  return (
    <span data-testid="chrome-brand-mark" {...stylex.props(styles.mark)}>
      <RumikMark size={18} />
    </span>
  );
}

/** The hairline between the strip's groups: workspace, history, tabs. */
export function ChromeSeparator() {
  return <span aria-hidden="true" {...stylex.props(styles.separator)} />;
}

function useTitleBarInset(): number {
  const mac = isMac();
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!mac) return;
    return onFullscreenChange(setFullscreen);
  }, [mac]);
  return mac && !fullscreen ? MAC_TRAFFIC_LIGHT_INSET : 0;
}

type WindowChromeApi = {
  /** The element the signed-in desktop shell puts its tab bar in; `null` until the strip mounts. */
  slot: HTMLElement | null;
  setSlot(element: HTMLElement | null): void;
  /** Reports that a signed-in shell is showing its tab bar. */
  setTabBarPresent(present: boolean): void;
  tabBarPresent: boolean;
  /** Settings shown from the strip: only while no tab bar is there (signed out, splash, picker). */
  settingsOpen: boolean;
  toggleSettings(): void;
};

const WindowChromeContext = createContext<WindowChromeApi | null>(null);

/**
 * State shared by the always-on strip and the app below it. Provided once at the root, so the
 * strip exists on every screen (sign-in, picker, splash, failure card) and a macOS overlay title
 * bar has a drag region and an inset there too. The signed-in shell never owns it.
 */
export function WindowChromeProvider({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [tabBarPresent, setTabBarPresent] = useState(false);
  const [requested, setRequested] = useState(false);
  const toggleSettings = useCallback(() => setRequested((value) => !value), []);

  // Once a signed-in shell shows its tab bar, Settings is a tab: the strip's own request ends.
  useEffect(() => {
    if (tabBarPresent) setRequested(false);
  }, [tabBarPresent]);

  const api = useMemo<WindowChromeApi>(
    () => ({
      slot,
      setSlot,
      setTabBarPresent,
      tabBarPresent,
      settingsOpen: requested && !tabBarPresent,
      toggleSettings,
    }),
    [slot, tabBarPresent, requested, toggleSettings],
  );
  return <WindowChromeContext.Provider value={api}>{children}</WindowChromeContext.Provider>;
}

/** `null` outside a provider (a shell rendered alone, as a component test does): no strip, no bar. */
export function useWindowChrome(): WindowChromeApi | null {
  return useContext(WindowChromeContext);
}

/**
 * The always-on strip above everything the app shows. Signed out it carries the app name and a
 * Settings button, so Settings stays reachable without an account; signed in it holds the tab bar.
 */
export function WindowChrome() {
  const chrome = useWindowChrome();
  const t = useTranslations();
  const inset = useTitleBarInset();
  if (chrome === null) return null;
  const { setSlot, tabBarPresent, settingsOpen, toggleSettings } = chrome;
  return (
    // On macOS the strip is the title bar: `deep` makes all of it drag (and a double click zoom),
    // and Tauri leaves out buttons and other focusable controls so the tabs and the Settings button
    // stay clickable. Windows and Linux keep their native title bar, so the strip is no drag region.
    <header
      data-tauri-drag-region={isMac() ? "deep" : undefined}
      {...stylex.props(styles.chrome, inset > 0 ? styles.startForTrafficLights : styles.start)}
    >
      {tabBarPresent ? null : <h1 {...stylex.props(styles.brand)}>{t("common.appName")}</h1>}
      <div ref={setSlot} {...stylex.props(styles.slot)} />
      {tabBarPresent ? null : (
        <>
          <span {...stylex.props(styles.spacer)} />
          <button
            type="button"
            aria-pressed={settingsOpen}
            onClick={toggleSettings}
            {...stylex.props(styles.settings, settingsOpen && styles.settingsOn)}
          >
            {t("settings.title")}
          </button>
        </>
      )}
    </header>
  );
}

/**
 * Puts `children` (the workspace switcher and the tab bar) in the strip. `present` says the bar really draws tabs: until
 * then (no tab state yet, for a member with no saved tabs and no warm team) the strip keeps its own
 * Settings button, so Settings stays reachable. Renders nothing outside a strip, so a shell
 * rendered alone keeps its own layout.
 */
export function ChromeTabBarSlot({
  children,
  present = true,
}: {
  children: ReactNode;
  present?: boolean;
}) {
  const chrome = useWindowChrome();
  const setTabBarPresent = chrome?.setTabBarPresent;
  // Before paint, so the strip's own brand never shows beside the shell's mark.
  useLayoutEffect(() => {
    if (!present) return;
    setTabBarPresent?.(true);
    return () => setTabBarPresent?.(false);
  }, [present, setTabBarPresent]);
  if (chrome?.slot == null) return null;
  return createPortal(children, chrome.slot);
}
