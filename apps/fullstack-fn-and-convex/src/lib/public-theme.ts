import { useEffect, useState } from "react";

export type PublicTheme = "obsidian" | "paper";

const STORAGE_KEY = "rumik-public-theme";

function readStoredTheme(): PublicTheme | null {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === "paper" || saved === "obsidian" ? saved : null;
  } catch {
    return null;
  }
}

function storeTheme(theme: PublicTheme): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    return;
  }
}

/**
 * The public Obsidian/Paper preference shared by the auth, legal and pre-session frames: reads the
 * stored choice after mount, toggles the document's `.dark` class and persists every change.
 */
export function usePublicTheme(): {
  theme: PublicTheme;
  isPaper: boolean;
  setTheme: (theme: PublicTheme) => void;
} {
  const [theme, setTheme] = useState<PublicTheme>("obsidian");
  const isPaper = theme === "paper";

  useEffect(() => {
    const saved = readStoredTheme();
    if (saved !== null) setTheme(saved);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", !isPaper);
    storeTheme(theme);
  }, [isPaper, theme]);

  return { theme, isPaper, setTheme };
}
