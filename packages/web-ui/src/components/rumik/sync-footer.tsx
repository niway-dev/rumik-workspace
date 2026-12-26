import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { type UiCopy, useUiCopy } from "../../lib/copy/context";
import { UI_COPY } from "../../lib/copy/ui-copy";
import { RejectedDrawer, type RejectedDrawerProps } from "./rejected-drawer";
import { SyncStatus, type SyncStatusProps } from "./sync-status";

const styles = stylex.create({
  button: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    cursor: "pointer",
    padding: "2px 4px",
    textAlign: "left",
  },
  last: { color: v5.ink3, display: "block", fontSize: typeScale.small, paddingInline: "4px" },
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `at` was, in the footer's short form ("5 min ago"). */
export function formatLastSynced(
  at: number,
  now: number,
  copy: SyncCopy = UI_COPY.nav.sync,
): string {
  const age = Math.max(0, now - at);
  if (age < MINUTE) return copy.justNow;
  if (age < HOUR) return copy.minutesAgo({ count: Math.floor(age / MINUTE) });
  if (age < DAY) return copy.hoursAgo({ count: Math.floor(age / HOUR) });
  return copy.daysAgo({ count: Math.floor(age / DAY) });
}

/** The "Last synced" line, only while the engine cannot reach the server. */
function lastSyncedLine(status: FooterStatus, now: number, copy: SyncCopy): string | null {
  if (status.state !== "offline" && status.state !== "error") return null;
  if (status.lastSyncedAt === undefined) return null;
  return status.lastSyncedAt === null
    ? copy.neverSynced
    : copy.lastSynced({ when: formatLastSynced(status.lastSyncedAt, now, copy) });
}

/** The slice of the sync engine's status the footer reads (`SyncStatus` of `@rumik/application/sync` fits it). */
export type FooterStatus = {
  state: "idle" | "syncing" | "offline" | "error";
  pending: number;
  rejected: number;
  errorCode?: string | undefined;
  /**
   * When the last sync finished, from the previous session too. `undefined` means the caller
   * does not provide it (no line is shown); `null` means this device never synced.
   */
  lastSyncedAt?: number | null | undefined;
};

type SyncCopy = UiCopy["nav"]["sync"];

/** The engine's state as the sidebar footer shows it; `rejected > 0` overrides every state. */
export function footerStateOf(
  status: FooterStatus,
  copy: SyncCopy = UI_COPY.nav.sync,
): SyncStatusProps {
  if (status.rejected > 0) {
    return { state: "conflict", label: copy.needsAttention({ count: status.rejected }) };
  }
  switch (status.state) {
    case "syncing":
      return { state: "syncing", label: copy.syncing };
    case "offline":
      return {
        state: "offline",
        label: status.pending > 0 ? copy.offlineWaiting({ count: status.pending }) : copy.offline,
      };
    case "error":
      return status.errorCode === "UNAUTHENTICATED"
        ? {
            state: "offline",
            label:
              status.pending > 0
                ? copy.signedOutWaiting({ count: status.pending })
                : copy.signedOut,
          }
        : { state: "conflict", label: copy.error };
    case "idle":
      return { state: "synced", label: copy.synced };
  }
}

export type SyncFooterProps = Pick<
  RejectedDrawerProps,
  "items" | "reasonOf" | "onCopy" | "onDismiss"
> & {
  status: FooterStatus;
  /** The clock for the "Last synced" age; defaults to `Date.now()`. */
  now?: number;
};

/** The sync state in the sidebar; with rejected changes it opens the rejected drawer. */
export function SyncFooter({ status, now = Date.now(), ...drawer }: SyncFooterProps) {
  const copy = useUiCopy().nav.sync;
  const [open, setOpen] = useState(false);
  const { state, label } = footerStateOf(status, copy);
  const last = lastSyncedLine(status, now, copy);
  return (
    <>
      {status.rejected > 0 ? (
        <button type="button" onClick={() => setOpen(true)} {...stylex.props(styles.button)}>
          <SyncStatus state={state} label={label} />
        </button>
      ) : (
        <SyncStatus state={state} label={label} />
      )}
      {last === null ? null : <span {...stylex.props(styles.last)}>{last}</span>}
      <RejectedDrawer open={open} onOpenChange={setOpen} {...drawer} />
    </>
  );
}
