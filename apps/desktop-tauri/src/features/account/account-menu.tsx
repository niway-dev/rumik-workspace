import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { countOfflineDrafts, useSyncEngine, useSyncPendingCount } from "@rumik/sync-react";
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
  useUiCopy,
  type ThemePreference,
  type UiCopy,
} from "@rumik/web-ui";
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

const NEXT_THEME: Record<ThemePreference, ThemePreference> = {
  system: "light",
  light: "dark",
  dark: "system",
};

/** What a sign-out that empties the replica deletes for good, as a sentence. */
function lossText(words: UiCopy["feedback"]["account"], pending: number, drafts: number): string {
  const changes = words.changes({ count: pending });
  if (drafts === 0) return words.lossChanges({ changes });
  const local = words.drafts({ count: drafts });
  return pending === 0
    ? words.lossDrafts({ drafts: local })
    : words.lossBoth({ changes, drafts: local });
}

/**
 * The account control at the foot of the rail: the avatar opens who is signed in, Preferences in
 * Settings, the Theme row that cycles System, Light and Dark, and the two sign-out actions. Both
 * sign-out actions drop the cached profile so the next offline launch opens nothing; only "remove
 * local data" empties the replica first, and asks first when changes are unsynced or a doc draft is
 * only here. Outside the gate there is no profile to close, so it renders nothing.
 */
export function AccountMenu({
  onOpenPreferences,
  theme,
  onThemeChange,
}: {
  onOpenPreferences: () => void;
  theme: ThemePreference;
  onThemeChange: (next: ThemePreference) => void;
}) {
  const words = useUiCopy().feedback.account;
  const themeWords = useUiCopy().nav.theme;
  const onClosed = useCloseProfile();
  const identity = useAccountIdentity();
  const { store, signOutLocal } = useSyncEngine();
  const pending = useSyncPendingCount();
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
        <DropdownMenuTrigger
          aria-label={words.account}
          title={words.account}
          {...stylex.props(styles.trigger)}
        >
          <Avatar name={name === "" ? (email === "" ? words.account : email) : name} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="right">
          {email === "" ? null : <DropdownMenuLabel>{email}</DropdownMenuLabel>}
          <DropdownMenuItem onClick={onOpenPreferences}>{words.preferences}</DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => onThemeChange(NEXT_THEME[theme])}
            aria-label={themeWords.current({ theme: themeWords[theme] })}
          >
            {themeWords.current({ theme: themeWords[theme] })}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={busy} onClick={() => void onClosed()}>
            {words.signOut}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={busy} onClick={() => void askToRemoveLocal()}>
            {words.signOutRemove}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{words.removeTitle}</AlertDialogTitle>
            <AlertDialogDescription role="alert">
              {lossText(words, pending, drafts)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{words.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={() => void removeLocal()}
            >
              {words.removeAnyway}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
