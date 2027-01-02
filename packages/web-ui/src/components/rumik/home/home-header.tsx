import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { footerStateOf } from "../sync-footer";
import { RejectedDrawer } from "../rejected-drawer";
import { SyncStatus } from "../sync-status";
import { useUiCopy } from "../../../lib/copy/context";
import type { HomeScreenCopy } from "./home-screen-copy";
import type { HomeScreenSetup, HomeScreenSync } from "./home-screen-types";

const narrow = "@media (max-width: 479px)";

const styles = stylex.create({
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "0.0625rem",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    flexWrap: { default: "nowrap", [narrow]: "wrap" },
    gap: "0.5rem",
    height: { default: "2.75rem", [narrow]: "auto" },
    minHeight: "2.75rem",
    paddingBlock: { default: 0, [narrow]: "0.5rem" },
    paddingInlineEnd: "0.75rem",
    paddingInlineStart: "1rem",
    width: "100%",
  },
  greeting: {
    color: v5.ink,
    flexBasis: { default: "auto", [narrow]: "100%" },
    fontSize: "0.9375rem",
    fontWeight: 600,
    letterSpacing: "-0.01em",
    margin: 0,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  date: { color: v5.ink2, flexShrink: 0, fontSize: "0.8125rem" },
  spacer: { flex: "1 1 0" },
  sync: {
    alignItems: "center",
    display: "inline-flex",
    flexShrink: 0,
    paddingInlineEnd: "0.375rem",
  },
  syncButton: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderStyle: "none",
    borderRadius: "0.375rem",
    cursor: "pointer",
    display: "inline-flex",
    padding: 0,
  },
  focusRing: {
    outlineColor: { ":focus-visible": v5Accent.acc },
    outlineOffset: "0.0625rem",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "0.125rem",
  },
  ghost: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderColor: "transparent",
    borderRadius: "0.375rem",
    borderStyle: "solid",
    borderWidth: "0.0625rem",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    gap: "0.375rem",
    height: "1.75rem",
    paddingInline: "0.5rem",
    whiteSpace: "nowrap",
  },
  ghostHover: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    color: { default: v5.ink2, ":hover": v5.ink },
  },
  outlineGhost: { borderColor: v5.line2, color: v5.ink },
  primary: {
    alignItems: "center",
    backgroundColor: v5.cta,
    borderColor: "transparent",
    borderRadius: "0.375rem",
    borderStyle: "solid",
    borderWidth: "0.0625rem",
    color: v5.ctaInk,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    fontWeight: 500,
    gap: "0.375rem",
    height: "1.75rem",
    paddingInline: "0.5rem",
    whiteSpace: "nowrap",
  },
  primaryFocus: {
    outlineColor: { ":focus-visible": v5.ctaInk },
  },
  primaryDisabled: { cursor: "not-allowed", opacity: 0.42 },
  key: { fontFamily: v5.fontMono, fontSize: "0.6875rem", opacity: 0.7 },
});

export function HomeHeader({
  copy,
  greeting,
  dateLabel,
  setup,
  keys,
  sync,
  onNewDoc,
  onNewIssue,
  newIssueDisabled = false,
}: {
  copy: HomeScreenCopy;
  greeting: string;
  dateLabel: string;
  setup?: HomeScreenSetup;
  keys: { createIssue: string[] };
  sync: HomeScreenSync;
  onNewDoc(): void;
  onNewIssue(): void;
  newIssueDisabled?: boolean;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const syncCopy = useUiCopy().nav.sync;
  const { state, label } = footerStateOf(sync.status, syncCopy);
  const rejected = sync.status.rejected > 0;
  return (
    <header {...stylex.props(styles.header)}>
      <h1 {...stylex.props(styles.greeting)}>{greeting}</h1>
      <span {...stylex.props(styles.date)}>{dateLabel}</span>
      <span {...stylex.props(styles.spacer)} />
      <span {...stylex.props(styles.sync)}>
        {rejected ? (
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            {...stylex.props(styles.syncButton, styles.focusRing)}
          >
            <SyncStatus state={state} label={label} />
          </button>
        ) : (
          <SyncStatus state={state} label={label} />
        )}
      </span>
      {setup === undefined ? null : (
        <button
          type="button"
          onClick={setup.onClick}
          {...stylex.props(styles.ghost, styles.ghostHover, styles.focusRing)}
        >
          {setup.label}
        </button>
      )}
      <button
        type="button"
        onClick={onNewDoc}
        {...stylex.props(styles.ghost, styles.ghostHover, styles.outlineGhost, styles.focusRing)}
      >
        {copy.newDoc}
      </button>
      <button
        type="button"
        onClick={onNewIssue}
        disabled={newIssueDisabled}
        {...stylex.props(
          styles.primary,
          styles.focusRing,
          styles.primaryFocus,
          newIssueDisabled && styles.primaryDisabled,
        )}
      >
        {copy.newIssue}
        {keys.createIssue.length === 0 ? null : (
          <span {...stylex.props(styles.key)}>{keys.createIssue.join("")}</span>
        )}
      </button>
      <RejectedDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        items={sync.items}
        reasonOf={sync.reasonOf}
        onCopy={sync.onCopy}
        onDismiss={sync.onDismiss}
      />
    </header>
  );
}
