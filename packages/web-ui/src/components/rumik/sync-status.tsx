import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  root: {
    alignItems: "center",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    gap: "6px",
  },
  dot: { borderRadius: "50%", boxSizing: "border-box", flexShrink: 0, height: "6px", width: "6px" },
  synced: { backgroundColor: v5.live },
  syncing: {
    backgroundColor: "transparent",
    borderColor: v5Accent.acc,
    borderStyle: "solid",
    borderWidth: "1.5px",
  },
  offline: { backgroundColor: v5.dink },
  conflict: { backgroundColor: v5.danger },
});

export type SyncState = "synced" | "syncing" | "offline" | "conflict";
export type SyncStatusProps = { state: SyncState; label: string };

/** A 6px state dot and a mono label, announced politely as a status. */
export function SyncStatus({ state, label }: SyncStatusProps) {
  return (
    <span role="status" {...stylex.props(styles.root)}>
      <span aria-hidden {...stylex.props(styles.dot, styles[state])} />
      {label}
    </span>
  );
}
