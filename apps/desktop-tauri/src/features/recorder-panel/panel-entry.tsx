import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createTauriPanelTransport } from "./panel-transport";
import { RecorderPanelWindow } from "./recorder-panel-window";

/** The webview of the `recorder` window: no auth, no sync, no settings; only the panel. */
export function mountRecorderPanel(): void {
  const frame =
    new URLSearchParams(window.location.search).get("frame") === "flush" ? "flush" : "round";
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";
  document.body.style.margin = "0";
  document.body.style.overflow = "hidden";
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <RecorderPanelWindow transport={createTauriPanelTransport()} frame={frame} />
    </StrictMode>,
  );
}
