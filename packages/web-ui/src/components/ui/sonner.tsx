"use client";

import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useTheme } from "next-themes";
import { Toaster as Sonner } from "sonner";
import type { ToasterProps } from "sonner";

/*
 * Sonner draws its own elements, so the surface arrives as custom properties: a toast of every
 * type is `surf` with a `line2` border, and only its icon carries the type's color. What Sonner
 * has no variable for (radius, shadow, layer, focus, icon colors) is in `styles.css`.
 */
const tones = ["normal", "success", "info", "warning", "error"] as const;

const surface = Object.fromEntries(
  tones.flatMap((tone) => [
    [`--${tone}-bg`, v5.surf],
    [`--${tone}-border`, v5.line2],
    [`--${tone}-text`, v5.ink],
  ]),
);

const Toaster = (props: ToasterProps) => {
  const { theme = "system" } = useTheme();
  return (
    <Sonner
      className="toaster group"
      data-slot="sonner"
      style={
        {
          ...surface,
          "--toast-shadow": `${v5.sheen}, ${v5.shadow}`,
          "--toast-accent": v5Accent.acc,
          "--toast-success": v5.live,
          "--toast-error": v5.danger,
          "--toast-muted": v5.ink2,
        } as React.CSSProperties
      }
      theme={theme as ToasterProps["theme"]}
      {...props}
    />
  );
};

export { Toaster };
