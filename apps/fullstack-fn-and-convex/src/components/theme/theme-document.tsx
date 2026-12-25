import { ScriptOnce } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { PAPER_CLASSES, Toaster } from "@rumik/web-ui";

import { bodyThemeScript, headThemeScript } from "@/lib/theme/before-paint";
import type { ThemePreference } from "@/lib/theme/preference";
import {
  applyThemePreference,
  renewThemeCookie,
  subscribeTheme,
  useIsDark,
} from "@/lib/theme/store";

/*
 * Critical inline styles, so the page is never drawn in the wrong colors while the stylesheets load.
 * They key on the `.dark` class of `<html>`, which the server renders from the cookie and the head
 * script settles, so they stay right when the choice changes. The colors are `--background` and
 * `--foreground` of `@rumik/tokens`.
 */
const CRITICAL_STYLES = `
  html {
    background-color: #f7f6f3;
    color: #181816;
    color-scheme: light;
  }
  html.dark {
    background-color: #0a0a09;
    color: #e6e6e3;
    color-scheme: dark;
  }
  html, body {
    margin: 0;
    padding: 0;
  }
  body {
    background-color: inherit;
    color: inherit;
  }
`;

/**
 * The document around the app. `preference` is the one the server read; it is the first render only,
 * later changes move the classes on the document (`ThemeEffect`), never these props.
 */
export function ThemeDocument({
  preference,
  head,
  children,
}: {
  preference: ThemePreference;
  head: ReactNode;
  children: ReactNode;
}) {
  // `system` is drawn dark here; the head script settles it before anything is painted.
  const light = preference === "light";
  return (
    <html lang="en" className={light ? undefined : "dark"} suppressHydrationWarning>
      <head>
        <style dangerouslySetInnerHTML={{ __html: CRITICAL_STYLES }} />
        <ScriptOnce>{headThemeScript()}</ScriptOnce>
        {head}
      </head>
      <body className={light ? PAPER_CLASSES.join(" ") : undefined} suppressHydrationWarning>
        <ScriptOnce>{bodyThemeScript(PAPER_CLASSES)}</ScriptOnce>
        {children}
      </body>
    </html>
  );
}

/** Follows the choice after the first paint: another tab, the settings page, or the OS scheme. */
export function ThemeEffect() {
  useEffect(() => {
    renewThemeCookie();
    applyThemePreference();
    return subscribeTheme(applyThemePreference);
  }, []);
  return null;
}

/** The toaster draws with its own light and dark defaults, so it is told which one is on screen. */
export function ThemedToaster() {
  const dark = useIsDark();
  return (
    <Toaster
      theme={dark ? "dark" : "light"}
      richColors
      offset={{ bottom: 76 }}
      mobileOffset={{ bottom: 96 }}
    />
  );
}
