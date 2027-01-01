import { useNavigate } from "@tanstack/react-router";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { markNewDocFocus, useUiCopy } from "@rumik/web-ui";

import { useDocsActions } from "@/components/docs/use-docs-actions";
import { errorMessage } from "@/lib/convex-errors";

/**
 * The command menu's create row and Home's New doc: a doc with the typed title (or untitled) in the member's private drafts, opened
 * once the server has it. A second press while one create is in flight is ignored.
 */
export function useCreatePrivateDoc(slug: string, workspaceId: string): (title?: string) => void {
  const actions = useDocsActions(workspaceId);
  const { store } = useSyncEngine();
  const navigate = useNavigate();
  const offline = useSyncStatus().state === "offline";
  const offlineReason = useUiCopy().docs.landing.offlineReason;
  const creating = useRef(false);
  return useCallback(
    (title = "") => {
      if (creating.current) return;
      if (offline) {
        toast.error(offlineReason);
        return;
      }
      creating.current = true;
      void (async () => {
        try {
          // Read when asked, so the shell holds no subscription for it.
          const access = await store.getAccessState();
          const scopeKey = access?.scopes.find((scope) => scope.startsWith("user:"));
          if (scopeKey === undefined) {
            toast.error("Your private drafts are not on this device yet.");
            return;
          }
          const docId = await actions.createDoc({ scopeKey, title });
          markNewDocFocus(docId);
          await navigate({
            to: "/w/$slug/docs",
            params: { slug },
            search: { doc: docId, tab: "editor" },
          });
        } catch (error) {
          toast.error(errorMessage(error));
        } finally {
          creating.current = false;
        }
      })();
    },
    [actions, store, navigate, slug, offline, offlineReason],
  );
}
