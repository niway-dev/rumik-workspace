import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import styles from "./account.module.css";

/** What went wrong while opening the account, in the plain sentence the member reads. */
export type GateProblemKind = "no-account" | "timeout";

const COPY: Record<GateProblemKind, { title: string; body: string }> = {
  "no-account": {
    title: "Could not open your account",
    body: "You are signed in, but the server has no account for this session. The account may have been removed, or the session belongs to another server.",
  },
  timeout: {
    title: "Signing in is taking too long",
    body: "The server did not answer in time. It may be unreachable, or your saved session may have expired.",
  },
};

/**
 * The way out of a launch that would otherwise show "Loading…" forever: what failed, which account
 * is signed in when known, **Retry**, and **Sign out** (clears the stored session so the sign-in
 * screen appears).
 */
export function GateProblem({
  kind,
  email,
  onRetry,
  onSignOut,
}: {
  kind: GateProblemKind;
  email: string | null;
  onRetry: () => void;
  onSignOut: () => void;
}) {
  const { title, body } = COPY[kind];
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
            Retry
          </Button>
          <Button type="button" variant="secondary" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
      </Card>
    </div>
  );
}
