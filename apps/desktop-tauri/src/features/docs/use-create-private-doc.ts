import { useCallback, useRef, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { markNewDocFocus, useUiCopy } from "@rumik/web-ui";
import { useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import { createTabId } from "@/features/tabs/tabs-storage";
import { useDocsActions } from "./use-docs-actions";
import { useErrorMessage } from "@rumik/i18n/ui";

/**
 * The command menu's create row and the Home's New doc: a doc with the typed title (or untitled)
 * in the member's private drafts, opened once the server has it, with the cursor in its title. A
 * second press while one create is in flight is ignored. The app has no toast host, so a failure
 * (including being offline) is kept for the shell to show.
 */
export function useCreatePrivateDoc(workspaceId: string) {
  const errorMessage = useErrorMessage();
  const t = useTranslations("docsScreen");
  const offlineReason = useUiCopy().docs.landing.offlineReason;
  const actions = useDocsActions(workspaceId);
  const { store } = useSyncEngine();
  const offline = useSyncStatus().state === "offline";
  const { dispatch } = useDesktopTabs();
  const creating = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const create = useCallback(
    (title = "") => {
      if (creating.current) return;
      creating.current = true;
      setFailure(null);
      if (offline) {
        setFailure(offlineReason);
        creating.current = false;
        return;
      }
      void (async () => {
        try {
          // Read when asked, so the shell holds no subscription for it.
          const access = await store.getAccessState();
          const scopeKey = access?.scopes.find((scope) => scope.startsWith("user:"));
          if (scopeKey === undefined) {
            setFailure(t("privateDraftsMissing"));
            return;
          }
          const docId = await actions.createDoc({ scopeKey, title });
          markNewDocFocus(docId);
          dispatch({
            type: "go",
            location: { kind: "docs", docId, tab: "editor" },
            id: createTabId(),
          });
        } catch (error) {
          setFailure(errorMessage(error));
        } finally {
          creating.current = false;
        }
      })();
    },
    [actions, store, dispatch, t, offline, offlineReason],
  );
  const dismiss = useCallback(() => setFailure(null), []);
  return { create, failure, dismiss };
}
