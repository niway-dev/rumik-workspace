import "./harness.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BoardScreen, FiltersScreen, ListScreen } from "./screens";

// Routes: ?view=board (default), ?view=list, ?view=filters (shoot.ts opens the Filter popover).
const view = new URLSearchParams(window.location.search).get("view");
const Screen = view === "list" ? ListScreen : view === "filters" ? FiltersScreen : BoardScreen;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Screen />
  </StrictMode>,
);
