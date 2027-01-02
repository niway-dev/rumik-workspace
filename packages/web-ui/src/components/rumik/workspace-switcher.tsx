import * as stylex from "@stylexjs/stylex";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { ModePill } from "./workspace-auth/workspace-identity-card";
import { WorkspaceMark } from "./workspace-auth/workspace-mark";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  trigger: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: radii.control,
    cursor: "pointer",
    display: "flex",
    height: "36px",
    justifyContent: "center",
    padding: 0,
    width: "36px",
  },
  titleBarTrigger: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink,
    cursor: "default",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 600,
    gap: "7px",
    height: "28px",
    letterSpacing: "-0.01em",
    maxWidth: "190px",
    outlineColor: { ":focus-visible": v5Accent.acc, default: "transparent" },
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    paddingBlock: 0,
    paddingInline: "8px",
  },
  titleBarName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  titleBarChevron: { color: v5.ink3, flexShrink: 0 },
  popover: {
    backgroundColor: v5.chrome,
    borderColor: v5.line2,
    borderRadius: radii.menu,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "10px",
    width: "340px",
  },
  caption: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    paddingInline: "6px",
    textTransform: "uppercase",
  },
  group: { display: "flex", flexDirection: "column", gap: "4px" },
  groupHeader: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.small,
    fontWeight: 600,
    gap: "6px",
    padding: "4px 6px 2px",
  },
  groupName: { minWidth: 0, overflowWrap: "anywhere" },
  hostMono: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.mono, fontWeight: 400 },
  row: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: radii.control,
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "10px",
    padding: "7px 6px",
    textAlign: "left",
    width: "100%",
  },
  rowMain: { display: "flex", flex: "1 1 auto", flexDirection: "column", gap: "2px", minWidth: 0 },
  rowTitle: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "6px", minWidth: 0 },
  rowName: { fontWeight: 600, minWidth: 0, overflowWrap: "anywhere" },
  rowEmail: { color: v5.ink3, fontSize: typeScale.small, overflowWrap: "anywhere" },
  rowStatus: { color: v5.ink3, flexShrink: 0, fontSize: typeScale.small },
  current: { color: v5.live, flexShrink: 0, display: "inline-flex" },
  divider: { backgroundColor: v5.line, height: "1px", marginBlock: "2px" },
  action: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: radii.chip,
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    minHeight: "30px",
    paddingInline: "6px",
    textAlign: "left",
    width: "100%",
  },
  signOut: { color: v5.ink2 },
});

export type SwitcherDeploymentMode = "cloud" | "self-hosted";

export interface SwitcherWorkspace {
  readonly id: string;
  readonly name: string;
  readonly current: boolean;
}

/**
 * One deployment's group in the switcher: its cached workspaces (or none before a first
 * sign-in), the resolved mode, and the session state that decides `Sign in` on its rows.
 */
export interface SwitcherDeploymentGroup {
  readonly id: string;
  readonly name: string;
  readonly mode: SwitcherDeploymentMode;
  /** "Hosted by Rumik" for a trusted Cloud deployment, or the exact punycode host. */
  readonly hostLabel: string;
  readonly logoUrl: string | null;
  readonly deploymentOrigin: string;
  readonly email: string | null;
  readonly hasSession: boolean;
  /** The deployment on screen: names the trigger while no workspace is known to be current. */
  readonly active?: boolean;
  readonly workspaces: readonly SwitcherWorkspace[];
}

export interface SwitcherCopy {
  readonly caption: string;
  readonly addWorkspace: string;
  readonly workspaceSettings: string;
  readonly signIn: string;
  readonly currentWorkspace: string;
  readonly switchWorkspace: (name: string) => string;
  readonly signOut: (name: string) => string;
}

export const DEFAULT_SWITCHER_COPY: SwitcherCopy = {
  caption: "Workspaces on this device",
  addWorkspace: "+ Add a workspace",
  workspaceSettings: "Workspace settings",
  signIn: "Sign in",
  currentWorkspace: "Current workspace",
  switchWorkspace: (name) => `${name}, switch workspace`,
  signOut: (name) => `Sign out of ${name}`,
};

export type WorkspaceSwitcherProps = {
  groups: readonly SwitcherDeploymentGroup[];
  /** Switching to a workspace; `null` picks a deployment with no cached workspaces yet. */
  onSelect: (deploymentId: string, workspaceId: string | null) => void;
  onAdd: () => void;
  onSettings: () => void;
  /** An optional extra row above Workspace settings. */
  overview?: { label: string; onSelect: () => void } | undefined;
  onSignOut: () => void;
  /** Localized strings for the desktop; English defaults for the web. */
  copy?: SwitcherCopy;
  /**
   * Where the trigger sits. `rail` (the web): the 36 px workspace mark. `title-bar` (the desktop's
   * window strip): the workspace name and a chevron, opening downwards.
   */
  placement?: "rail" | "title-bar";
};

/**
 * The workspace switcher: a trigger in the web's rail or the desktop's title bar, opening a 340 px
 * popover grouped by deployment. It is presentational: callbacks carry every action and the caller decides how a
 * workspace is reached.
 */
export function WorkspaceSwitcher({
  groups,
  onSelect,
  onAdd,
  onSettings,
  overview,
  onSignOut,
  copy = DEFAULT_SWITCHER_COPY,
  placement = "rail",
}: WorkspaceSwitcherProps) {
  const common = useUiCopy().common;
  const [open, setOpen] = useState(false);
  const currentGroup =
    groups.find((group) => group.workspaces.some((workspace) => workspace.current)) ??
    groups.find((group) => group.active === true) ??
    groups[0];
  const currentWorkspace = currentGroup?.workspaces.find((workspace) => workspace.current);
  const currentName = currentWorkspace?.name ?? currentGroup?.name ?? common.workspace;
  const currentLogo = currentGroup?.logoUrl ?? null;
  const currentOrigin = currentGroup?.deploymentOrigin ?? "";
  const inTitleBar = placement === "title-bar";
  const showGroupHeaders = groups.length > 1;

  const choose = (deploymentId: string, workspaceId: string | null) => {
    setOpen(false);
    onSelect(deploymentId, workspaceId);
  };
  const run = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={copy.switchWorkspace(currentName)}
        aria-expanded={open}
        data-testid="workspace-switcher-trigger"
        data-workspace-switcher-trigger=""
        title={inTitleBar ? currentName : undefined}
        {...stylex.props(inTitleBar ? styles.titleBarTrigger : styles.trigger)}
      >
        {inTitleBar ? (
          <>
            <span {...stylex.props(styles.titleBarName)}>{currentName}</span>
            <ChevronDown size={12} aria-hidden {...stylex.props(styles.titleBarChevron)} />
          </>
        ) : (
          <WorkspaceMark
            name={currentName}
            logoUrl={currentLogo}
            deploymentOrigin={currentOrigin}
            size={24}
          />
        )}
      </PopoverTrigger>
      <PopoverContent
        side={inTitleBar ? "bottom" : "right"}
        align="start"
        sideOffset={8}
        aria-label={copy.caption}
        style={styles.popover}
      >
        <p {...stylex.props(styles.caption)}>{copy.caption}</p>
        <div {...stylex.props(styles.group)}>
          {groups.map((group) => (
            <div key={group.id} {...stylex.props(styles.group)}>
              {showGroupHeaders ? (
                <div {...stylex.props(styles.groupHeader)}>
                  <span {...stylex.props(styles.groupName)}>{group.name}</span>
                  <ModePill displayMode={group.mode} />
                  <span {...stylex.props(styles.hostMono)}>{group.hostLabel}</span>
                </div>
              ) : null}
              {group.workspaces.length === 0 ? (
                <button
                  type="button"
                  {...stylex.props(styles.row)}
                  onClick={() => choose(group.id, null)}
                >
                  <WorkspaceMark
                    name={group.name}
                    logoUrl={group.logoUrl}
                    deploymentOrigin={group.deploymentOrigin}
                    size={30}
                  />
                  <span {...stylex.props(styles.rowMain)}>
                    <span {...stylex.props(styles.rowTitle)}>
                      <span {...stylex.props(styles.rowName)}>{group.name}</span>
                      <ModePill displayMode={group.mode} />
                    </span>
                    {group.email === null ? null : (
                      <span {...stylex.props(styles.rowEmail)}>{group.email}</span>
                    )}
                  </span>
                  {group.hasSession ? null : (
                    <span {...stylex.props(styles.rowStatus)}>{copy.signIn}</span>
                  )}
                </button>
              ) : (
                group.workspaces.map((workspace) => (
                  <button
                    key={workspace.id}
                    type="button"
                    aria-current={workspace.current ? "true" : undefined}
                    {...stylex.props(styles.row)}
                    onClick={() => choose(group.id, workspace.id)}
                  >
                    <WorkspaceMark
                      name={workspace.name}
                      logoUrl={group.logoUrl}
                      deploymentOrigin={group.deploymentOrigin}
                      size={30}
                    />
                    <span {...stylex.props(styles.rowMain)}>
                      <span {...stylex.props(styles.rowTitle)}>
                        <span {...stylex.props(styles.rowName)}>{workspace.name}</span>
                        <ModePill displayMode={group.mode} />
                      </span>
                      {group.email === null ? null : (
                        <span {...stylex.props(styles.rowEmail)}>{group.email}</span>
                      )}
                    </span>
                    {!group.hasSession ? (
                      <span {...stylex.props(styles.rowStatus)}>{copy.signIn}</span>
                    ) : workspace.current ? (
                      <span
                        role="img"
                        aria-label={copy.currentWorkspace}
                        {...stylex.props(styles.current)}
                      >
                        <Check size={14} aria-hidden />
                      </span>
                    ) : null}
                  </button>
                ))
              )}
            </div>
          ))}
        </div>
        <div {...stylex.props(styles.divider)} aria-hidden="true" />
        <button type="button" {...stylex.props(styles.action)} onClick={() => run(onAdd)}>
          {copy.addWorkspace}
        </button>
        {overview === undefined ? null : (
          <button
            type="button"
            {...stylex.props(styles.action)}
            onClick={() => run(overview.onSelect)}
          >
            {overview.label}
          </button>
        )}
        <button type="button" {...stylex.props(styles.action)} onClick={() => run(onSettings)}>
          {copy.workspaceSettings}
        </button>
        <button
          type="button"
          {...stylex.props(styles.action, styles.signOut)}
          onClick={() => run(onSignOut)}
        >
          {copy.signOut(currentName)}
        </button>
      </PopoverContent>
    </Popover>
  );
}
