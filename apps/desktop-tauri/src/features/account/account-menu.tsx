import { useState } from "react";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { useDesktopProfileOrNull } from "@/features/sync/desktop-sync-provider";
import { clearTabsForProfile } from "@/features/tabs/tabs-storage";
import { Button } from "@/ui/button";
import { ServerSwitcherButton } from "@/features/servers/server-switcher";
import { useCloseProfile } from "./account-actions";
import styles from "./account.module.css";

/**
 * Sign-out actions for the sidebar. Both drop the cached profile so the next offline launch opens
 * nothing; only "remove local data" empties the replica first. Renders nothing outside the gate.
 */
export function AccountMenu() {
  const onClosed = useCloseProfile();
  return onClosed === null ? null : <AccountActions onClosed={onClosed} />;
}

function AccountActions({ onClosed }: { onClosed: () => Promise<void> }) {
  const { signOutLocal } = useSyncEngine();
  const { pending } = useSyncStatus();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const profile = useDesktopProfileOrNull();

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

  return (
    <div className={styles.bar}>
      <ServerSwitcherButton />
      {confirming ? (
        <>
          <span role="alert" className={styles.confirm}>
            {pending} {pending === 1 ? "change has" : "changes have"} not synced and will be lost.
          </span>
          <Button variant="danger" disabled={busy} onClick={() => void removeLocal()}>
            Remove anyway
          </Button>
          <Button disabled={busy} onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <Button disabled={busy} onClick={() => void onClosed()}>
            Sign out
          </Button>
          <Button
            disabled={busy}
            onClick={() => (pending > 0 ? setConfirming(true) : void removeLocal())}
          >
            Sign out and remove local data
          </Button>
        </>
      )}
    </div>
  );
}
