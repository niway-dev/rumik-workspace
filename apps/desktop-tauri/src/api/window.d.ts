import type { DesktopApi } from "./types";

declare global {
  interface Window {
    /** Installed by `app/bootstrap.tsx` before the first render; replaced by a fake in tests. */
    api: DesktopApi;
  }
}
