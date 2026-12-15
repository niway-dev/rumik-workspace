import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { RumikMark } from "@rumik/web-ui";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { TextField } from "@/ui/text-field";
import { signInErrorMessage } from "@/lib/oauth-errors";
import { useServers } from "@/features/servers/servers-context";
import { CopyLink } from "./copy-link";
import styles from "./account.module.css";

export type SignInClient = {
  signIn: {
    email(input: { email: string; password: string }): Promise<{
      data: unknown;
      error: { code?: string; status?: number; message?: string } | null;
    }>;
  };
};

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
  const servers = useServers();
  const googleFailure =
    servers?.googleFailure && servers.googleFailure.profileId === servers.activeServerId
      ? servers.googleFailure
      : null;
  const failureId = googleFailure?.id;

  // The browser told us the sign-in failed: the "finish in your browser" hint no longer applies.
  useEffect(() => {
    if (failureId !== undefined) setBrowserOpened(false);
  }, [failureId]);

  const google = async (): Promise<void> => {
    if (!onGoogleSignIn) return;
    setBusy(true);
    setError(null);
    setBrowserOpened(false);
    servers?.clearGoogleFailure();
    try {
      onBeforeSignIn?.();
      await onGoogleSignIn();
      setBrowserOpened(true);
    } catch (cause) {
      setError(signInErrorMessage({ message: cause instanceof Error ? cause.message : undefined }));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    servers?.clearGoogleFailure();
    try {
      onBeforeSignIn?.();
      const result = await authClient.signIn.email({ email, password });
      if (result.error) setError(signInErrorMessage(result.error));
      else onSignedIn();
    } catch (cause) {
      setError(signInErrorMessage({ message: cause instanceof Error ? cause.message : undefined }));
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
            {googleFailure ? (
              <div role="alert" className={styles.error}>
                <strong>{googleFailure.title}</strong>
                <p>{googleFailure.body}</p>
              </div>
            ) : null}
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
