import { Toaster } from "@rumik/web-ui";
import { useUpdateNotice } from "./use-update-notice";

/**
 * The window's one toast host. It sits beside the workspace's session, not inside it: an update can
 * be ready, and the app menu can be asked for one, before any workspace opens, and a switch of
 * workspace must not bring back a notice the member closed.
 */
export function AppToasts() {
  useUpdateNotice();
  return <Toaster />;
}
