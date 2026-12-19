import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import styles from "./account.module.css";

/** What went wrong while opening the account, in the plain sentence the member reads. */
export type GateProblemKind = "no-account" | "timeout";

function copyOf(
  kind: GateProblemKind,
  serverName: string | undefined,
): { title: string; body: string } {
  if (kind === "no-account") {
    return {
      title: "Could not open your account",
      body: "You are signed in, but the server has no account for this session. The account may have been removed, or the session belongs to another server.",
    };
  }
  const named = serverName !== undefined && serverName !== "";
  return {
    title: named ? `Can't reach ${serverName}` : "Can't reach your server",
    body: `${named ? serverName : "The server"} did not answer in time. Check your connection, or try again. If your saved session expired, sign out and sign in again.`,
  };
}

/**
 * The way out of a launch that would otherwise wait forever: what failed, which account is signed
 * in when known, **Try again**, **Change server** (when the app holds several), **Work offline**
 * (only when a local replica exists) and **Sign out** (clears the stored session so the sign-in
 * screen appears).
 */
export function GateProblem({
  kind,
  email,
  serverName,
  onRetry,
  onSignOut,
  onChangeServer,
  onWorkOffline,
}: {
  kind: GateProblemKind;
  email: string | null;
  serverName?: string;
  onRetry: () => void;
  onSignOut: () => void;
  onChangeServer?: () => void;
  onWorkOffline?: () => void;
}) {
  const { title, body } = copyOf(kind, serverName);
  return (
    <div className={styles.center}>
      <Card title={title}>
        <p role="alert">{body}</p>
        {email === null ? null : (
          <p className={styles.identityEmail}>
            Signed in as <strong>{email}</strong>
          </p>
        )}
        <div className={styles.noticeActions}>
          <Button type="button" onClick={onRetry}>
            Try again
          </Button>
          {onWorkOffline === undefined || kind !== "timeout" ? null : (
            <Button type="button" variant="secondary" onClick={onWorkOffline}>
              Work offline
            </Button>
          )}
          {onChangeServer === undefined ? null : (
            <Button type="button" variant="secondary" onClick={onChangeServer}>
              Change server
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
      </Card>
    </div>
  );
}
