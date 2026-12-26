import { typeScale } from "@rumik/tokens/type.stylex";
import * as stylex from "@stylexjs/stylex";
import type { MouseEvent } from "react";
import { SidebarItem } from "@rumik/web-ui";

const styles = stylex.create({
  groupLabel: { fontSize: typeScale.caption, opacity: 0.7, padding: "4px 8px" },
});

function DraftGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3.5 1.5h5l2.5 2.5v8.5h-7.5v-11Z" />
      <path d="M8.5 1.5V4H11M5.5 7h3M5.5 9.5h3" />
    </svg>
  );
}

/** The member's open private draft: its name and the number of changes in it. */
export type DesktopDraft = { name: string; count: number; teamId: string };

/**
 * The way back to the open private draft, in the panel's foot: it opens the issues of the team the
 * draft's first change targets. The row is the way back, never the place you are, so it is never
 * marked current beside the team's own Issues row. A draft with no changes shows nothing.
 */
export function DesktopPrivateDraftEntry({
  draft,
  label,
  onOpen,
  onAuxOpen,
}: {
  draft: DesktopDraft | null;
  label: string;
  onOpen: (teamId: string, event?: MouseEvent<HTMLElement>) => void;
  /** A middle click (or any other auxiliary button): the shell opens the place in a new tab. */
  onAuxOpen: (teamId: string, event: MouseEvent<HTMLElement>) => void;
}) {
  if (draft === null) return null;
  return (
    <section aria-label={label}>
      <div {...stylex.props(styles.groupLabel)}>{label}</div>
      <SidebarItem
        label={draft.name}
        count={draft.count}
        icon={<DraftGlyph />}
        onClick={(event) => onOpen(draft.teamId, event)}
        onAuxClick={(event) => onAuxOpen(draft.teamId, event)}
      />
    </section>
  );
}
