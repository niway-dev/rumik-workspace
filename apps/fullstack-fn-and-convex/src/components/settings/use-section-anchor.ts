import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import { SETTING_HIGHLIGHT_MS, isTeamSettingsPageId, SETTINGS } from "@rumik/web-ui";
import { v5Accent } from "@rumik/tokens/v5.stylex";

/**
 * Some screens a search result leads to still draw their own sections instead of settings rows:
 * the agents, usage and the single team settings page. For those, the heading of
 * the section stands for the setting. Pages built from `SettingsRow` need none of this.
 */
const HEADINGS: Readonly<Record<string, readonly string[]>> = {
  "agent-list": ["Your agents"],
  "usage-storage": ["Attachment storage"],
  "usage-agent-writes": ["Live estimated usage"],
  "team-general": ["Team"],
  "team-members": ["Members"],
  "team-statuses": ["Statuses"],
  "team-labels": ["Labels"],
  "team-projects": ["Projects"],
  "team-github": ["GitHub", "GitHub repositories", "GitHub automation rules"],
};

/** How long to wait for a section whose data is still loading. */
const WAIT_MS = 8000;

export function headingsOfSetting(settingId: string): readonly string[] {
  // The hash is the member's to type: `#constructor` must not reach the object's prototype.
  if (Object.hasOwn(HEADINGS, settingId)) return HEADINGS[settingId] ?? [];
  const page = SETTINGS.find((setting) => setting.id === settingId)?.page;
  return isTeamSettingsPageId(page) ? (HEADINGS[page] ?? []) : [];
}

/** A jump stops following its section as soon as the member scrolls, types or clicks. */
const HANDS_ON = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/**
 * Scrolls to, and briefly lights, the section the address' hash names. These screens load their
 * sections one by one, and what loads above the target pushes it away, so the jump follows its
 * section until the wait is over.
 */
export function useSectionAnchor() {
  const hash = useLocation({ select: (location) => location.hash });
  const pathname = useLocation({ select: (location) => location.pathname });
  const key = useLocation({ select: (location) => location.state.__TSR_key });

  useEffect(() => {
    const names = headingsOfSetting(hash);
    if (names.length === 0) return;
    let lit = false;
    const reveal = () => {
      const heading = [...document.querySelectorAll("h2")].find((element) =>
        names.includes(element.textContent?.trim() ?? ""),
      );
      const section = heading?.parentElement;
      if (!section) return;
      const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
      section.scrollIntoView?.({ block: "start", behavior: still || lit ? "auto" : "smooth" });
      if (lit) return;
      lit = true;
      section.animate?.(
        [
          { backgroundColor: v5Accent.accSoft, boxShadow: `0 0 0 1px ${v5Accent.acc}` },
          { backgroundColor: v5Accent.accSoft, boxShadow: `0 0 0 1px ${v5Accent.acc}` },
        ],
        { duration: SETTING_HIGHLIGHT_MS },
      );
    };
    const observer = new MutationObserver(reveal);
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const event of HANDS_ON) window.removeEventListener(event, stop, true);
    };
    const timer = setTimeout(stop, WAIT_MS);
    for (const event of HANDS_ON) window.addEventListener(event, stop, true);
    observer.observe(document.body, { childList: true, subtree: true });
    reveal();
    return stop;
  }, [hash, pathname, key]);
}
