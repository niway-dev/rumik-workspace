import { useNavigate } from "@tanstack/react-router";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { useSyncEngine } from "@rumik/sync-react";

import { useDocsActions } from "@/components/docs/use-docs-actions";
import { errorMessage } from "@/lib/convex-errors";

/**
 * The command menu's create row: a doc with the typed title in the member's private drafts, opened
 * once the server has it. A second press while one create is in flight is ignored.
 */
export function useCreatePrivateDoc(slug: string, workspaceId: string): (title: string) => void {
  const actions = useDocsActions(workspaceId);
  const { store } = useSyncEngine();
  const navigate = useNavigate();
  const creating = useRef(false);
  return useCallback(
    (title: string) => {
      if (creating.current) return;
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
    [actions, store, navigate, slug],
  );
}
