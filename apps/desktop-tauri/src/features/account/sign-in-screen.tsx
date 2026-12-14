import { useState, type FormEvent, type ReactNode } from "react";
import { RumikMark } from "@rumik/web-ui";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { TextField } from "@/ui/text-field";
import { CopyLink } from "./copy-link";
import styles from "./account.module.css";

export type SignInClient = {
  signIn: {
    email(input: { email: string; password: string }): Promise<{
      data: unknown;
      error: { code?: string; message?: string } | null;
    }>;
  };
};

/** Better Auth's `error.code` to a sentence a person can act on. */
function messageFor(error: { code?: string; message?: string }): string {
  if (error.code === "INVALID_EMAIL_OR_PASSWORD") return "Wrong email or password.";
  if (error.code === "EMAIL_NOT_VERIFIED") return "Verify your email first. We sent you a link.";
  return error.message || "Something went wrong";
}

export function SignInScreen({
  authClient,
  webUrl,
  onSignedIn,
  onBeforeSignIn,
  onGoogleSignIn,
  serverLabel,
  notice,
}: {
  authClient: SignInClient;
  webUrl: string;
  onSignedIn: () => void;
  onBeforeSignIn?: () => void;
  /**
   * Starts the system-browser Google sign-in. The session arrives later through the
   * `rumik://auth/callback` deep link, so this only opens the browser. Omit it to hide the button.
   */
  onGoogleSignIn?: () => Promise<void>;
  /** The server and its switcher, shown above the card when the app can hold several servers. */
  serverLabel?: ReactNode;
  notice?: ReactNode;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [browserOpened, setBrowserOpened] = useState(false);

  const google = async (): Promise<void> => {
    if (!onGoogleSignIn) return;
    setBusy(true);
    setError(null);
    setBrowserOpened(false);
    try {
      onBeforeSignIn?.();
      await onGoogleSignIn();
      setBrowserOpened(true);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onBeforeSignIn?.();
      const result = await authClient.signIn.email({ email, password });
      if (result.error) setError(messageFor(result.error));
      else onSignedIn();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`${styles.center} ${styles.screen}`}>
      <span className={styles.brand}>
        <RumikMark size={22} />
      </span>
      {serverLabel}
      <Card title="Sign in" description="Use the account you created on the web.">
        {notice}
        {onGoogleSignIn ? (
          <div className={styles.form}>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void google()}>
              Continue with Google
            </Button>
            {browserOpened ? (
              <p role="status" className={styles.hint}>
                Finish signing in in your browser, then come back to Rumik.
              </p>
            ) : null}
            <p className={styles.hint}>Or use your email:</p>
          </div>
        ) : null}
        <form className={styles.form} onSubmit={(event) => void submit(event)}>
          <label className={styles.field}>
            Email
            <TextField
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label className={styles.field}>
            Password
            <TextField
              type="password"
              autoComplete="current-password"
              placeholder="Your password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          {error !== null && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <Button type="submit" variant="primary" disabled={busy}>
            Sign in
          </Button>
        </form>
        {webUrl === "" ? null : (
          <>
            <p className={styles.hint}>New here? Create an account on the web:</p>
            <CopyLink url={`${webUrl}/auth/signup`} />
          </>
        )}
      </Card>
    </div>
  );
}
