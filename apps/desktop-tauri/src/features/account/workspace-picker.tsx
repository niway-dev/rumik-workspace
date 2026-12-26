import { useEffect, useRef } from "react";
import { Button } from "@rumik/web-ui";
import { DEFAULT_SERVER_PROFILE_ID } from "@/lib/server-profile";
import { TitledCard } from "@/components/titled-card";
import { SignedInAs } from "./account-identity";
import { CopyLink } from "./copy-link";
import { readLastWorkspace, writeLastWorkspace } from "./account-storage";
import styles from "./account.module.css";

export type WorkspaceOption = { workspaceId: string; name: string; slug: string; role: string };

export function WorkspacePicker({
  workspaces,
  webUrl,
  serverProfileId = DEFAULT_SERVER_PROFILE_ID,
  email = null,
  onSignOut,
  onCreate,
  onSelect,
}: {
  workspaces: WorkspaceOption[];
  webUrl: string;
  serverProfileId?: string;
  /** The signed-in account, shown when there is no workspace: a wrong account is the usual cause. */
  email?: string | null;
  /** Ends the session; with it the empty state offers Sign out. */
  onSignOut?: () => void;
  /** Starts the native onboarding flow to create another workspace. */
  onCreate?: () => void;
  onSelect: (workspaceId: string) => void;
}) {
  const choose = (workspaceId: string) => {
    writeLastWorkspace(workspaceId, serverProfileId);
    onSelect(workspaceId);
  };

  // A single workspace, or the remembered one while it is still listed, opens without a click.
  // The ref keeps a re-render with the same list from choosing twice.
  const chosen = useRef(false);
  useEffect(() => {
    if (chosen.current) return;
    const remembered = readLastWorkspace(serverProfileId);
    const pick =
      workspaces.length === 1
        ? workspaces[0]
        : workspaces.find((workspace) => workspace.workspaceId === remembered);
    if (pick === undefined) return;
    chosen.current = true;
    choose(pick.workspaceId);
    // `choose` only closes over `onSelect`; the list is what decides.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaces]);

  if (workspaces.length === 0) {
    return (
      <div className={styles.center}>
        <TitledCard title="No workspace">
          <p>You are not in a workspace yet. Create your first workspace to get started.</p>
          {onCreate === undefined ? (
            webUrl === "" ? null : (
              <CopyLink url={webUrl} />
            )
          ) : (
            <Button type="button" variant="outline" onClick={onCreate}>
              Create workspace
            </Button>
          )}
          {onSignOut === undefined ? null : <SignedInAs email={email} onSignOut={onSignOut} />}
        </TitledCard>
      </div>
    );
  }

  return (
    <div className={styles.center}>
      <TitledCard title="Choose a workspace">
        <ul className={styles.workspaceList}>
          {workspaces.map((workspace) => (
            <li key={workspace.workspaceId}>
              <Button
                type="button"
                variant="outline"
                className={styles.workspaceButton}
                onClick={() => choose(workspace.workspaceId)}
              >
                {workspace.name} <span className={styles.role}>{workspace.role}</span>
              </Button>
            </li>
          ))}
        </ul>
        {onCreate === undefined ? null : (
          <div className={styles.pickerActions}>
            <Button type="button" variant="outline" onClick={onCreate}>
              Create workspace
            </Button>
          </div>
        )}
      </TitledCard>
    </div>
  );
}
