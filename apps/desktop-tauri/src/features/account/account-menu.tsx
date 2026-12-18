import type { ComponentProps, ReactNode } from "react";
import { useState } from "react";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  DropdownMenuItem,
  DropdownMenuSeparator,
  RumikSidebarSwitcher,
} from "@rumik/web-ui";
import { openExternalUrl } from "@/lib/open-external-url";
import { useDesktopProfileOrNull } from "@/features/sync/desktop-sync-provider";
import { clearTabsForProfile } from "@/features/tabs/tabs-storage";
import { ServerSwitcherMenuItem } from "@/features/servers/server-switcher";
import { useCloseProfile } from "./account-actions";

/**
 * The workspace menu of the sidebar: server, Preferences (in the browser) and the two sign-out
 * actions. Both sign-out actions drop the cached profile so the next offline launch opens nothing;
 * only "remove local data" empties the replica first, and asks first when changes are unsynced.
 */
export function WorkspaceAccountSwitcher({
  name,
  mark,
  preferencesUrl,
  nameLink,
}: {
  name: string;
  /** The app's logo, shown before the workspace name. */
  mark?: ReactNode;
  /** The web's Preferences address; absent when no workspace is open. */
  preferencesUrl?: string;
  /** When given, the name opens the Workspace page and only the chevron opens this menu. */
  nameLink?: ComponentProps<typeof RumikSidebarSwitcher>["nameLink"];
}) {
  const onClosed = useCloseProfile();
  const { signOutLocal } = useSyncEngine();
  const { pending } = useSyncStatus();
  const profile = useDesktopProfileOrNull();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  // Closing the profile unmounts the provider, which stops the engine, waits for its round and
  // closes the store; only "remove local data" empties the replica first.
  const removeLocal = async (close: () => Promise<void>) => {
    setBusy(true);
    // First, before anything awaits: the tabs are wiped and `saveTabs` refuses writes while the
    // replica is still being emptied. A plain sign out keeps them.
    if (profile !== null) clearTabsForProfile(profile);
    try {
      await signOutLocal();
    } finally {
      await close();
    }
  };

  // The confirm dialog sits beside the switcher, not inside its menu: the menu closes on a click.
  return (
    <>
      <RumikSidebarSwitcher
        name={name}
        mark={mark}
        {...(nameLink === undefined ? {} : { nameLink })}
      >
        <ServerSwitcherMenuItem />
        {preferencesUrl === undefined ? null : (
          <DropdownMenuItem onClick={() => openExternalUrl(preferencesUrl)}>
            Preferences
          </DropdownMenuItem>
        )}
        {onClosed === null ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={busy} onClick={() => void onClosed()}>
              Sign out
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={busy}
              onClick={() => (pending > 0 ? setConfirming(true) : void removeLocal(onClosed))}
            >
              Sign out and remove local data
            </DropdownMenuItem>
          </>
        )}
      </RumikSidebarSwitcher>
      {onClosed === null ? null : (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove local data?</AlertDialogTitle>
              <AlertDialogDescription role="alert">
                {pending} {pending === 1 ? "change has" : "changes have"} not synced and will be
                lost.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={busy}
                onClick={() => void removeLocal(onClosed)}
              >
                Remove anyway
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
