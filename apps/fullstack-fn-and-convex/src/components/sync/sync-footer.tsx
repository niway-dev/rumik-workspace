import { ConvexError } from "convex/values";
import { toast } from "sonner";
import { useRejected, useSyncStatus } from "@rumik/sync-react";
import { SyncFooter as SyncFooterView, type RejectedEntry } from "@rumik/web-ui";

import { errorMessage } from "@/lib/convex-errors";

/** The reason in plain words: the code's copy, wrapped the way `errorMessage` reads a `ConvexError`. */
const reasonOf = (item: RejectedEntry): string =>
  errorMessage(new ConvexError({ code: item.code, message: item.message }));

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    toast.error("Could not copy. Select the text instead.");
    throw error;
  }
  toast.success("Copied");
}

/** The sync state in the sidebar; with rejected changes it opens the rejected drawer. */
export function SyncFooter() {
  const status = useSyncStatus();
  const { items, dismiss } = useRejected();
  return (
    <SyncFooterView
      status={status}
      items={items}
      reasonOf={reasonOf}
      onCopy={copy}
      onDismiss={dismiss}
    />
  );
}
