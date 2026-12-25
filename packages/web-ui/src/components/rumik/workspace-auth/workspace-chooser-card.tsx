import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { DeploymentMode } from "@rumik/domain/deployment";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import { AuthScreenFrame, authStyles } from "./auth-screen-frame";
import { ModePill } from "./workspace-identity-card";
import { WorkspaceMark } from "./workspace-mark";

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  rowFrame: {
    alignItems: "center",
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
  },
  rowMain: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderWidth: 0,
    borderRadius: radii.card,
    color: "inherit",
    cursor: "pointer",
    display: "flex",
    flexGrow: 1,
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "12px",
    minWidth: 0,
    padding: "12px",
    textAlign: "left",
  },
  rowInfo: { display: "flex", flexDirection: "column", gap: "2px", flexGrow: 1, minWidth: 0 },
  rowRight: { alignItems: "center", display: "flex", gap: "6px", paddingRight: "8px" },
  rowStatusIn: { color: v5.live, fontSize: typeScale.small, fontWeight: 500, whiteSpace: "nowrap" },
  rowStatusOut: { color: v5.ink3, fontSize: typeScale.small, whiteSpace: "nowrap" },
  rowMeta: { color: v5.ink3, fontSize: typeScale.small, lineHeight: 1.4, overflowWrap: "anywhere" },
  rowHost: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.mono },
  overflowBtn: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderWidth: 0,
    borderRadius: radii.chip,
    color: { default: v5.ink3, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    fontSize: "16px",
    height: "28px",
    justifyContent: "center",
    lineHeight: 1,
    width: "28px",
  },
  confirmRow: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexBasis: "100%",
    flexWrap: "wrap",
    gap: "8px",
    padding: "10px 12px",
  },
  confirmText: { color: v5.ink2, flexGrow: 1, fontSize: typeScale.small, margin: 0 },
  dangerBtn: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.danger,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.danger,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    fontWeight: 500,
    height: "32px",
    paddingInline: "10px",
  },
  smallBtn: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    fontWeight: 500,
    height: "32px",
    paddingInline: "10px",
  },
});

export type ChooserWorkspaceEntry = {
  id: string;
  name: string;
  logoUrl: string | null;
  deploymentOrigin: string;
  /** Resolved by the caller with `resolveDisplayMode`. */
  displayMode: DeploymentMode;
  /** Exact normalized host, punycode preserved. */
  host: string;
  lastEmail?: string | null;
  signedIn: boolean;
  /** Unsynced outbox rows on the active workspace; asks before removing. */
  unsyncedCount?: number;
};

export type WorkspaceChooserCardProps = {
  entries: readonly ChooserWorkspaceEntry[];
  onSelect: (id: string) => void;
  onCopyAddress: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
  onCreateCloudWorkspace: () => void;
};

/** WS-Choose: stored workspaces with status, overflow actions and add/Cloud actions. */
export function WorkspaceChooserCard({
  entries,
  onSelect,
  onCopyAddress,
  onRemove,
  onAdd,
  onCreateCloudWorkspace,
}: WorkspaceChooserCardProps) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const headingId = useId();

  const requestRemove = (entry: ChooserWorkspaceEntry): void => {
    if ((entry.unsyncedCount ?? 0) > 0) setConfirmingId(entry.id);
    else onRemove(entry.id);
  };

  return (
    <AuthScreenFrame layout="chooser">
      <section {...stylex.props(authStyles.card)} aria-labelledby={headingId}>
        <div {...stylex.props(authStyles.headerStack)}>
          <h2 id={headingId} {...stylex.props(authStyles.heading)}>
            Choose a workspace
          </h2>
          <p {...stylex.props(authStyles.note)}>
            Each workspace keeps its own sign-in on this device.
          </p>
        </div>
        <ul {...stylex.props(styles.list)}>
          {entries.map((entry) => (
            <li key={entry.id} {...stylex.props(styles.rowFrame)}>
              <button
                type="button"
                {...stylex.props(styles.rowMain)}
                onClick={() => onSelect(entry.id)}
              >
                <WorkspaceMark
                  name={entry.name}
                  logoUrl={entry.logoUrl}
                  deploymentOrigin={entry.deploymentOrigin}
                />
                <span {...stylex.props(styles.rowInfo)}>
                  <span {...stylex.props(authStyles.wsTitleRow)}>
                    <span {...stylex.props(authStyles.wsName)}>{entry.name}</span>
                    <ModePill displayMode={entry.displayMode} />
                  </span>
                  <span {...stylex.props(styles.rowMeta)}>
                    {entry.lastEmail?.trim() ? entry.lastEmail : "Not signed in yet"}
                  </span>
                  {entry.displayMode === "self-hosted" ? (
                    <span {...stylex.props(styles.rowHost)} title={entry.host}>
                      {entry.host}
                    </span>
                  ) : null}
                </span>
                <span {...stylex.props(entry.signedIn ? styles.rowStatusIn : styles.rowStatusOut)}>
                  {entry.signedIn ? "Signed in" : "Sign in again"}
                </span>
              </button>
              <span {...stylex.props(styles.rowRight)}>
                <DropdownMenu
                  open={openMenuId === entry.id}
                  onOpenChange={(open) => setOpenMenuId(open ? entry.id : null)}
                >
                  <DropdownMenuTrigger
                    aria-label={`More for ${entry.name}`}
                    aria-expanded={openMenuId === entry.id}
                    {...stylex.props(styles.overflowBtn)}
                  >
                    ⋯
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => onCopyAddress(entry.id)}>
                      Copy workspace address
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onClick={() => requestRemove(entry)}>
                      Sign out and remove
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
              {confirmingId === entry.id ? (
                <div {...stylex.props(styles.confirmRow)} data-confirm-remove="">
                  <p {...stylex.props(styles.confirmText)}>
                    This workspace has unsynced changes. Removing it deletes them from this device.
                  </p>
                  <button
                    type="button"
                    {...stylex.props(styles.dangerBtn)}
                    onClick={() => {
                      setConfirmingId(null);
                      onRemove(entry.id);
                    }}
                  >
                    Sign out and remove
                  </button>
                  <button
                    type="button"
                    {...stylex.props(styles.smallBtn)}
                    onClick={() => setConfirmingId(null)}
                  >
                    Cancel
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        <button
          type="button"
          {...stylex.props(authStyles.outlineBtn, authStyles.buttonFull)}
          onClick={() => onAdd()}
        >
          + Add a workspace
        </button>
      </section>
      <button
        type="button"
        {...stylex.props(authStyles.quietBtn, authStyles.quietCenter)}
        onClick={() => onCreateCloudWorkspace()}
      >
        New to Rumik? Create a workspace on Rumik Cloud
      </button>
    </AuthScreenFrame>
  );
}
