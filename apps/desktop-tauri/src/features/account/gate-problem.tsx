import { Button } from "@rumik/web-ui";
import { TitledCard } from "@/components/titled-card";
import styles from "./account.module.css";

/** What went wrong while opening the account, in the plain sentence the member reads. */
export type GateProblemKind = "no-account" | "timeout";

function copyOf(
  kind: GateProblemKind,
  workspaceName: string | undefined,
): { title: string; body: string } {
  if (kind === "no-account") {
    return {
      title: "Could not open your account",
      body: "You are signed in, but this workspace has no account for this session. The account may have been removed, or the session belongs to another workspace.",
    };
  }
  const named = workspaceName !== undefined && workspaceName.trim() !== "";
  const name = named ? workspaceName.trim() : "this workspace";
  return {
    title: `Can't reach ${name}`,
    body: `${named ? name : "This workspace"} did not answer in time. Check your connection, or try again. If your saved session expired, sign out and sign in again.`,
  };
}

/**
 * The way out of a launch that would otherwise wait forever: what failed, which account is signed
 * in when known, **Try again**, **Switch workspace** (opens the chooser), **Work offline** (only
 * when a local replica exists) and **Sign out** (clears the stored session so the sign-in screen
 * appears).
 */
export function GateProblem({
  kind,
  email,
  workspaceName,
  hostLabel,
  onRetry,
  onSignOut,
  onSwitchWorkspace,
  onWorkOffline,
}: {
  kind: GateProblemKind;
  email: string | null;
  workspaceName?: string;
  /** Mono host for self-hosted workspaces; "Hosted by Rumik" for Cloud. */
  hostLabel?: string;
  onRetry: () => void;
  onSignOut: () => void;
  onSwitchWorkspace?: () => void;
  onWorkOffline?: () => void;
}) {
  const { title, body } = copyOf(kind, workspaceName);
  return (
    <div className={styles.center}>
      <TitledCard
        title={title}
        description={
          hostLabel === undefined || hostLabel === "" ? undefined : (
            <span className={styles.hostMono}>{hostLabel}</span>
          )
        }
      >
        <p role="alert">{body}</p>
        {email === null ? null : (
          <p className={styles.identityEmail}>
            Signed in as <strong>{email}</strong>
          </p>
        )}
        <div className={styles.noticeActions}>
          <Button type="button" variant="outline" onClick={onRetry}>
            Try again
          </Button>
          {onWorkOffline === undefined || kind !== "timeout" ? null : (
            <Button type="button" variant="outline" onClick={onWorkOffline}>
              Work offline
            </Button>
          )}
          {onSwitchWorkspace === undefined ? null : (
            <Button type="button" variant="outline" onClick={onSwitchWorkspace}>
              Switch workspace
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
      </TitledCard>
    </div>
  );
}
