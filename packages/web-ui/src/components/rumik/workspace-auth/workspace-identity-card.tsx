import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import type { DeploymentIdentity, DeploymentMode } from "@rumik/domain/deployment";

import { authStyles } from "./auth-screen-frame";
import { WorkspaceMark } from "./workspace-mark";

export function modeLabel(mode: DeploymentMode): string {
  return mode === "cloud" ? "Cloud" : "Self-hosted";
}

/** Mode pill shared by the identity card, invite notice and chooser rows. */
export function ModePill({ displayMode }: { displayMode: DeploymentMode }) {
  return (
    <span {...stylex.props(authStyles.pill)} data-mode-pill={displayMode}>
      {modeLabel(displayMode)}
    </span>
  );
}

export type WorkspaceIdentityCardProps = {
  identity: Pick<DeploymentIdentity, "name" | "logoUrl">;
  deploymentOrigin: string;
  /** Resolved by the caller with `resolveDisplayMode`; the card never decides it itself. */
  displayMode: DeploymentMode;
  /** Exact normalized host, punycode preserved. */
  host: string;
  /** Optional second host (the workspace's web app) shown only for self-hosted deployments. */
  secondaryHost?: string | null;
  found?: boolean;
  action?: ReactNode;
};

/**
 * Workspace identity card: name first, then the resolved mode pill and the secondary mono line
 * (`Hosted by Rumik` for a resolved cloud deployment, the exact host otherwise).
 */
export function WorkspaceIdentityCard({
  identity,
  deploymentOrigin,
  displayMode,
  host,
  secondaryHost = null,
  found = false,
  action,
}: WorkspaceIdentityCardProps) {
  return (
    <div
      {...stylex.props(authStyles.wsid, found && authStyles.wsidFound)}
      data-display-mode={displayMode}
      data-found={found ? "true" : undefined}
    >
      <WorkspaceMark
        name={identity.name}
        logoUrl={identity.logoUrl}
        deploymentOrigin={deploymentOrigin}
      />
      <div {...stylex.props(authStyles.wsInfo)}>
        <div {...stylex.props(authStyles.wsTitleRow)}>
          <span {...stylex.props(authStyles.wsName)}>{identity.name}</span>
          <ModePill displayMode={displayMode} />
        </div>
        <span {...stylex.props(authStyles.hostMono)}>
          {displayMode === "cloud" ? "Hosted by Rumik" : host}
        </span>
        {displayMode === "self-hosted" && secondaryHost ? (
          <span {...stylex.props(authStyles.hostMono)}>{secondaryHost}</span>
        ) : null}
      </div>
      {action === undefined ? null : <div {...stylex.props(authStyles.wsAction)}>{action}</div>}
    </div>
  );
}
