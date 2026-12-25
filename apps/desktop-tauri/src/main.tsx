import "./assets/base.css";
import "./app/v5.css";

if (new URLSearchParams(window.location.search).get("window") === "recorder") {
  // The menu bar panel is a separate, light webview: it never loads the app, auth or sync.
  void import("./features/recorder-panel/panel-entry").then((entry) => entry.mountRecorderPanel());
} else {
  void import("./app/bootstrap").then((entry) => entry.bootstrap());
}
