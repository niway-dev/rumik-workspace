import { Button } from "@/ui/button";
import styles from "./account.module.css";

/** The email of a Better Auth session, or `null` while there is none or it has no email. */
export function sessionEmail(data: unknown): string | null {
  if (typeof data !== "object" || data === null || !("user" in data)) return null;
  const user = (data as { user?: unknown }).user;
  if (typeof user !== "object" || user === null || !("email" in user)) return null;
  const email = (user as { email?: unknown }).email;
  return typeof email === "string" && email !== "" ? email : null;
}

/**
 * "Signed in as <email>" with a Sign out action. A wrong account is the usual reason a member sees
 * no workspace or a stuck launch, so every dead end shows which account it is and a way out.
 */
export function SignedInAs({ email, onSignOut }: { email: string | null; onSignOut: () => void }) {
  return (
    <div className={styles.identity}>
      {email === null ? null : (
        <span className={styles.identityEmail}>
          Signed in as <strong>{email}</strong>
        </span>
      )}
      <Button type="button" variant="secondary" onClick={onSignOut}>
        Sign out
      </Button>
    </div>
  );
}
