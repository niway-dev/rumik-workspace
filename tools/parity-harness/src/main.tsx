import "./harness.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  BoardScreen,
  FiltersScreen,
  ListScreen,
  ReadingDocScreen,
  ReadingPeekScreen,
} from "./screens";

// Routes: ?view=board (default), ?view=list, ?view=filters (shoot.ts opens the Filter popover),
// ?view=reading-peek and ?view=reading-doc (a long description and a doc body).
const view = new URLSearchParams(window.location.search).get("view");
const SCREENS = {
  list: ListScreen,
  filters: FiltersScreen,
  "reading-peek": ReadingPeekScreen,
  "reading-doc": ReadingDocScreen,
} as const;
const Screen = SCREENS[view as keyof typeof SCREENS] ?? BoardScreen;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Screen />
  </StrictMode>,
);
