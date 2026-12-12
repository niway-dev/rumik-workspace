import * as stylex from "@stylexjs/stylex";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { Button } from "@rumik/web-ui";

import { SyncFooter } from "./sync-footer";

const styles = stylex.create({
  footer: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0, width: "100%" },
  account: { alignItems: "center", display: "flex", gap: "8px", justifyContent: "space-between" },
  // A long email truncates instead of pushing the button out of the sidebar.
  email: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  signOut: { flexShrink: 0 },
});

/** The warning shown before sign-out when the outbox still holds changes: sign-out deletes them. */
export function unsyncedWarning(pending: number): string {
  return `${pending} ${pending === 1 ? "change has" : "changes have"} not synced and will be lost. Sign out anyway?`;
}

type Props = { email: string; onSignOut(): void };

/**
 * The sidebar footer: the sync state, the account and Sign out. A reload keeps the queued changes
 * (IndexedDB), but signing out deletes them with the replica, so the member confirms first. The
 * next member on this browser never reads this one's rows or queue.
 */
export function AccountFooter({ email, onSignOut }: Props) {
  const { signOutLocal } = useSyncEngine();
  const { pending } = useSyncStatus();

  const signOut = async () => {
    if (pending > 0 && !window.confirm(unsyncedWarning(pending))) return;
    await signOutLocal();
    onSignOut();
  };

  return (
    <div {...stylex.props(styles.footer)}>
      <SyncFooter />
      <div {...stylex.props(styles.account)}>
        <span {...stylex.props(styles.email)}>{email}</span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void signOut()}
          {...stylex.props(styles.signOut)}
        >
          Sign out
        </Button>
      </div>
    </div>
  );
}
