import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { RejectedDrawer, type RejectedDrawerProps } from "./rejected-drawer";
import { SyncStatus, type SyncStatusProps } from "./sync-status";

const styles = stylex.create({
  button: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    cursor: "pointer",
    padding: "2px 4px",
    textAlign: "left",
  },
});

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The slice of the sync engine's status the footer reads (`SyncStatus` of `@rumik/application/sync` fits it). */
export type FooterStatus = {
  state: "idle" | "syncing" | "offline" | "error";
  pending: number;
  rejected: number;
  errorCode?: string | undefined;
};

/** The engine's state as the sidebar footer shows it; `rejected > 0` overrides every state. */
export function footerStateOf(status: FooterStatus): SyncStatusProps {
  if (status.rejected > 0) {
    const need = status.rejected === 1 ? "needs" : "need";
    return {
      state: "conflict",
      label: `${plural(status.rejected, "change", "changes")} ${need} attention`,
    };
  }
  switch (status.state) {
    case "syncing":
      return { state: "syncing", label: "Syncing…" };
    case "offline":
      return {
        state: "offline",
        label:
          status.pending > 0
            ? `Offline — ${plural(status.pending, "change", "changes")} waiting`
            : "Offline",
      };
    case "error":
      return status.errorCode === "UNAUTHENTICATED"
        ? { state: "offline", label: "Signed out" }
        : { state: "conflict", label: "Sync error" };
    case "idle":
      return { state: "synced", label: "Synced" };
  }
}

export type SyncFooterProps = Pick<
  RejectedDrawerProps,
  "items" | "reasonOf" | "onCopy" | "onDismiss"
> & { status: FooterStatus };

/** The sync state in the sidebar; with rejected changes it opens the rejected drawer. */
export function SyncFooter({ status, ...drawer }: SyncFooterProps) {
  const [open, setOpen] = useState(false);
  const { state, label } = footerStateOf(status);
  return (
    <>
      {status.rejected > 0 ? (
        <button type="button" onClick={() => setOpen(true)} {...stylex.props(styles.button)}>
          <SyncStatus state={state} label={label} />
        </button>
      ) : (
        <SyncStatus state={state} label={label} />
      )}
      <RejectedDrawer open={open} onOpenChange={setOpen} {...drawer} />
    </>
  );
}
