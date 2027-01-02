// docs/features/web-ui-and-tokens.md
import { useEffect } from "react";

import { lazyView } from "@/lib/lazy-view";

export const importDialog = lazyView(() =>
  import("@/components/docs/markdown-import-dialog").then((m) => m.MarkdownImportDialog),
);
export const unpublishedReminder = lazyView(() =>
  import("@/components/nav/unpublished-reminder-body").then((m) => m.UnpublishedReminderBody),
);
export const issueOverlays = lazyView(() =>
  import("@/components/issues/issue-overlays").then((m) => m.IssueOverlays),
);

const EDITOR_VIEWS = [importDialog, unpublishedReminder, issueOverlays];

export function usePreloadEditorViews(): void {
  useEffect(() => {
    const load = () => {
      for (const view of EDITOR_VIEWS) void view.preload().catch(() => undefined);
    };
    const idle = typeof window.requestIdleCallback === "function";
    const handle = idle
      ? window.requestIdleCallback(load, { timeout: 4_000 })
      : window.setTimeout(load, 1_000);
    window.addEventListener("online", load);
    return () => {
      window.removeEventListener("online", load);
      if (idle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, []);
}
