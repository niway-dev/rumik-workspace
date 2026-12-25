import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAPER_CLASSES } from "@rumik/web-ui";

vi.mock("@tanstack/react-router", () => ({
  // The real one needs a router; on the server it is a plain inline script.
  ScriptOnce: ({ children }: { children: string }) => (
    <script dangerouslySetInnerHTML={{ __html: children }} />
  ),
}));

import { ThemeDocument, ThemeEffect } from "@/components/theme/theme-document";
import { bodyThemeScript, headThemeScript } from "@/lib/theme/before-paint";
import { parseThemePreference, readThemeCookie } from "@/lib/theme/preference";
import { setThemePreference, useThemePreference } from "@/lib/theme/store";

/** A matchMedia whose `prefers-color-scheme: dark` answer the test can flip and announce. */
function mockColorScheme(initialDark: boolean) {
  let dark = initialDark;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return dark;
    },
    media: query,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    set(next: boolean) {
      dark = next;
      listeners.forEach((listener) => listener());
    },
  };
}

const isDark = () => document.documentElement.classList.contains("dark");
const hasPaper = () => PAPER_CLASSES.every((name) => document.body.classList.contains(name));
const hasNoPaper = () => PAPER_CLASSES.every((name) => !document.body.classList.contains(name));

function setCookie(value: string) {
  document.cookie = `rumik-theme=${value}; Path=/`;
}

/** The inline scripts as the browser runs them: head first, then body. */
function runBeforePaint() {
  new Function(headThemeScript())();
  new Function(bodyThemeScript(PAPER_CLASSES))();
}

/** What the server sends for a request with this `Cookie` header. */
function serverHtml(cookieHeader: string): Document {
  const preference = parseThemePreference(readThemeCookie(cookieHeader));
  const html = renderToString(
    <ThemeDocument preference={preference} head={null}>
      <main />
    </ThemeDocument>,
  );
  return new DOMParser().parseFromString(html, "text/html");
}

beforeEach(() => {
  document.cookie = "rumik-theme=; Max-Age=0; Path=/";
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
  document.body.className = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("server render", () => {
  it.each([
    ["", "dark"],
    ["rumik-theme=dark", "dark"],
    ["rumik-theme=light", "light"],
    // The OS scheme is unknown on the server: the head script settles it before the first paint.
    ["rumik-theme=system", "dark"],
    ["rumik-theme=blue", "dark"],
    ["other=1; rumik-theme=light; more=2", "light"],
  ])("draws the cookie %j as %s", (cookie, scheme) => {
    const page = serverHtml(cookie);

    expect(page.documentElement.classList.contains("dark")).toBe(scheme === "dark");
    expect(PAPER_CLASSES.every((name) => page.body.classList.contains(name))).toBe(
      scheme === "light",
    );
    const critical = page.head.querySelector("style")?.textContent ?? "";
    expect(critical).toContain("html.dark");
    expect(critical).toContain("#f7f6f3");
    expect(critical).toContain("#0a0a09");
    expect(page.head.querySelector("script")?.textContent).toContain("rumik-theme");
    expect(page.body.firstElementChild?.tagName).toBe("SCRIPT");
  });
});

describe("before the first paint", () => {
  it.each([
    ["light", true, false],
    ["dark", false, true],
    ["system", true, true],
    ["system", false, false],
    ["blue", false, true],
  ])("settles a %s cookie with a dark OS %j", (cookie, systemDark, dark) => {
    mockColorScheme(systemDark);
    setCookie(cookie);
    // The classes of the opposite answer, as a server that could not know would leave them.
    document.documentElement.classList.toggle("dark", !dark);

    runBeforePaint();

    expect(isDark()).toBe(dark);
    expect(dark ? hasNoPaper() : hasPaper()).toBe(true);
  });

  it("is dark with nothing stored", () => {
    mockColorScheme(false);
    runBeforePaint();
    expect(isDark()).toBe(true);
    expect(hasNoPaper()).toBe(true);
    expect(readThemeCookie(document.cookie)).toBeNull();
  });

  it("imports the public pages' old choice once", () => {
    mockColorScheme(true);
    window.localStorage.setItem("rumik-public-theme", "paper");

    runBeforePaint();

    expect(readThemeCookie(document.cookie)).toBe("light");
    expect(window.localStorage.getItem("rumik-public-theme")).toBeNull();
    expect(hasPaper()).toBe(true);

    // A later choice wins: an old value that reappears is not read again.
    setCookie("dark");
    window.localStorage.setItem("rumik-public-theme", "paper");
    runBeforePaint();
    expect(readThemeCookie(document.cookie)).toBe("dark");
    expect(isDark()).toBe(true);
  });

  it("imports an old Obsidian choice as dark", () => {
    window.localStorage.setItem("rumik-public-theme", "obsidian");
    runBeforePaint();
    expect(readThemeCookie(document.cookie)).toBe("dark");
  });
});

describe("ThemeEffect", () => {
  it("follows the OS while the choice is System", () => {
    const os = mockColorScheme(true);
    setCookie("system");
    render(<ThemeEffect />);
    expect(isDark()).toBe(true);

    act(() => os.set(false));
    expect(isDark()).toBe(false);
    expect(hasPaper()).toBe(true);

    act(() => os.set(true));
    expect(isDark()).toBe(true);
    expect(hasNoPaper()).toBe(true);
  });

  it("ignores the OS while the choice is Light", () => {
    const os = mockColorScheme(false);
    setCookie("light");
    render(<ThemeEffect />);
    act(() => os.set(true));
    expect(isDark()).toBe(false);
  });

  it("applies a choice made on this page", () => {
    render(<ThemeEffect />);
    act(() => setThemePreference("light"));
    expect(isDark()).toBe(false);
    expect(hasPaper()).toBe(true);
    expect(readThemeCookie(document.cookie)).toBe("light");
  });

  it("follows a choice made in another tab", async () => {
    render(<ThemeEffect />);
    expect(isDark()).toBe(true);

    // The other tab wrote the shared cookie, then announced it.
    setCookie("light");
    const other = new BroadcastChannel("rumik-theme");
    other.postMessage("light");

    await waitFor(() => expect(isDark()).toBe(false));
    expect(hasPaper()).toBe(true);
    other.close();
  });
});

describe("useThemePreference", () => {
  function Choice(): ReactNode {
    const preference = useThemePreference();
    return (
      <button type="button" onClick={() => setThemePreference("system")}>
        {preference}
      </button>
    );
  }

  it("reads the cookie and follows a new choice", async () => {
    setCookie("light");
    render(<Choice />);
    const button = screen.getByRole("button", { name: "light" });
    await userEvent.click(button);
    expect(button).toHaveTextContent("system");
  });
});
