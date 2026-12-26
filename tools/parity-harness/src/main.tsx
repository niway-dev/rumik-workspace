import "./harness.css";
import * as stylex from "@stylexjs/stylex";
import { paperTheme, slatePaper } from "@rumik/tokens/v5.stylex";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ControlsScreen } from "./controls-screen";
import { GALLERY } from "./gallery-screens";
import {
  BoardScreen,
  CalendarScreen,
  DocsDesktopScreen,
  DocsScreen,
  EmptyBoardScreen,
  FiltersScreen,
  ListScreen,
  NewIssueScreen,
  ReadingDocScreen,
  ReadingPeekScreen,
} from "./screens";
import { SettingsScreen } from "./settings-screen";

// Routes: ?view=board (default), ?view=empty-board, ?view=list, ?view=calendar (add &locked for a read-only member), ?view=filters (shoot.ts opens the Filter popover),
// ?view=reading-peek and ?view=reading-doc (a long description and a doc body), ?view=docs and
// ?view=docs-desktop (the v7 Editor screen; the desktop one adds the .md mirror), ?view=new-issue
// (the New issue dialog over the board) and ?view=controls (every shared primitive and its states).
// ?view=settings (settings-screen.tsx) is the Settings shell; &page= picks the page.
// ?view=gallery-* (gallery-screens.tsx) draws the other product components.
// Any route takes &theme=paper for the light theme, put on the document as the desktop app does.
const params = new URLSearchParams(window.location.search);
if (params.get("theme") === "paper") {
  document.documentElement.classList.remove("dark");
  document.body.classList.add(
    ...(stylex.props(paperTheme, slatePaper).className ?? "").split(" ").filter(Boolean),
  );
}
const view = params.get("view");
const SCREENS = {
  "empty-board": EmptyBoardScreen,
  list: ListScreen,
  calendar: CalendarScreen,
  filters: FiltersScreen,
  "reading-peek": ReadingPeekScreen,
  "reading-doc": ReadingDocScreen,
  docs: DocsScreen,
  "docs-desktop": DocsDesktopScreen,
  "new-issue": NewIssueScreen,
  controls: ControlsScreen,
  settings: SettingsScreen,
  ...GALLERY,
} as const;
const Screen = SCREENS[view as keyof typeof SCREENS] ?? BoardScreen;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Screen />
  </StrictMode>,
);
