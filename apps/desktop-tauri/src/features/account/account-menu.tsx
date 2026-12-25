import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import {
  countOfflineDrafts,
  unsyncedLossText,
  useSyncEngine,
  useSyncStatus,
} from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Avatar,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@rumik/web-ui";
import { openExternalUrl } from "@/lib/open-external-url";
import { useDesktopProfileOrNull } from "@/features/sync/desktop-sync-provider";
import { clearTabsForProfile } from "@/features/tabs/tabs-storage";
import { useAccountIdentity, useCloseProfile } from "./account-actions";

const styles = stylex.create({
  trigger: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.control,
    borderStyle: "none",
    cursor: "pointer",
    display: "flex",
    height: "36px",
    justifyContent: "center",
    padding: 0,
    width: "36px",
  },
});

/**
 * The account control at the foot of the rail: the avatar opens who is signed in, Preferences in
 * the browser, and the two sign-out actions. Both sign-out actions drop the cached profile so the
 * next offline launch opens nothing; only "remove local data" empties the replica first, and asks
 * first when changes are unsynced or a doc draft is only here. Outside the gate there is no profile
 * to close, so it renders nothing.
 */
export function AccountMenu({ preferencesUrl }: { preferencesUrl?: string }) {
  const onClosed = useCloseProfile();
  const identity = useAccountIdentity();
  const { store, signOutLocal } = useSyncEngine();
  const { pending } = useSyncStatus();
  const profile = useDesktopProfileOrNull();
  const [confirming, setConfirming] = useState(false);
  const [drafts, setDrafts] = useState(0);
  const [busy, setBusy] = useState(false);

  if (onClosed === null) return null;

  const email = identity?.email ?? "";
  const name = identity?.name ?? "";

  // Closing the profile unmounts the provider, which stops the engine, waits for its round and
  // closes the store; only "remove local data" empties the replica first.
  const removeLocal = async () => {
    setBusy(true);
    // First, before anything awaits: the tabs are wiped and `saveTabs` refuses writes while the
    // replica is still being emptied. A plain sign out keeps them.
    if (profile !== null) clearTabsForProfile(profile);
    try {
      await signOutLocal();
    } finally {
      await onClosed();
    }
  };

  const askToRemoveLocal = async () => {
    const found = await countOfflineDrafts(store);
    setDrafts(found);
    if (pending + found > 0) setConfirming(true);
    else await removeLocal();
  };

  // The confirm dialog sits beside the menu, not inside it: the menu closes on a click.
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Account" title="Account" {...stylex.props(styles.trigger)}>
          <Avatar name={name === "" ? (email === "" ? "Account" : email) : name} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="right">
          {email === "" ? null : <DropdownMenuLabel>{email}</DropdownMenuLabel>}
          {preferencesUrl === undefined ? null : (
            <DropdownMenuItem onClick={() => openExternalUrl(preferencesUrl)}>
              Preferences
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={busy} onClick={() => void onClosed()}>
            Sign out
          </DropdownMenuItem>
          <DropdownMenuItem disabled={busy} onClick={() => void askToRemoveLocal()}>
            Sign out and remove local data
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove local data?</AlertDialogTitle>
            <AlertDialogDescription role="alert">
              {unsyncedLossText(pending, drafts)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={() => void removeLocal()}
            >
              Remove anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
