import { useEffect, useRef } from "react";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { DEFAULT_SERVER_PROFILE_ID } from "@/lib/server-profile";
import { CopyLink } from "./copy-link";
import { readLastWorkspace, writeLastWorkspace } from "./account-storage";
import styles from "./account.module.css";

export type WorkspaceOption = { workspaceId: string; name: string; slug: string; role: string };

export function WorkspacePicker({
  workspaces,
  webUrl,
  serverProfileId = DEFAULT_SERVER_PROFILE_ID,
  onSelect,
}: {
  workspaces: WorkspaceOption[];
  webUrl: string;
  serverProfileId?: string;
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
        <Card title="No workspace">
          <p>You are not in a workspace yet. Create one on the web.</p>
          {webUrl === "" ? null : <CopyLink url={webUrl} />}
        </Card>
      </div>
    );
  }

  return (
    <div className={styles.center}>
      <Card title="Choose a workspace">
        <ul className={styles.workspaceList}>
          {workspaces.map((workspace) => (
            <li key={workspace.workspaceId}>
              <Button
                className={styles.workspaceButton}
                onClick={() => choose(workspace.workspaceId)}
              >
                {workspace.name} <span className={styles.role}>{workspace.role}</span>
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
