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
  onGoogleSignIn?: () => Promise<string | void>;
  /** The server and its switcher, shown above the card when the app can hold several servers. */
  serverLabel?: ReactNode;
  notice?: ReactNode;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [browserOpened, setBrowserOpened] = useState(false);
  // The Google authorization URL of the browser sign-in in progress, for another browser profile.
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  // The `rumik://auth/callback` link the browser page shows, pasted when the browser could not
  // open the app (a `tauri dev` build on macOS owns no scheme).
  const [returnLink, setReturnLink] = useState("");
  const servers = useServers();
  const googleFailure =
    servers?.googleFailure && servers.googleFailure.profileId === servers.activeServerId
      ? servers.googleFailure
      : null;
  const failureId = googleFailure?.id;

  // The browser told us the sign-in failed: the "finish in your browser" hint no longer applies.
  useEffect(() => {
    if (failureId !== undefined) {
      setBrowserOpened(false);
      setAuthUrl(null);
    }
  }, [failureId]);

  const google = async (): Promise<void> => {
    if (!onGoogleSignIn) return;
    setBusy(true);
    setError(null);
    setBrowserOpened(false);
    setAuthUrl(null);
    servers?.clearGoogleFailure();
    try {
      onBeforeSignIn?.();
      const url = await onGoogleSignIn();
      setAuthUrl(typeof url === "string" && url.length > 0 ? url : null);
      setBrowserOpened(true);
    } catch (cause) {
      setError(signInErrorMessage({ message: cause instanceof Error ? cause.message : undefined }));
    } finally {
      setBusy(false);
    }
  };

  const finishFromLink = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!servers || returnLink.trim() === "") return;
    setBusy(true);
    try {
      await servers.completeSignInFromLink(returnLink);
      setReturnLink("");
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
              <>
                <p role="status" className={styles.hint}>
                  Finish signing in in your browser, then come back to Rumik.
                </p>
                {authUrl !== null ? (
                  <>
                    <p className={styles.hint}>
                      Wrong browser profile? Paste this link into the right one.
                    </p>
                    <CopyLink url={authUrl} label="Copy sign-in link" />
                  </>
                ) : null}
                {servers ? (
                  <form
                    className={styles.form}
                    aria-label="Finish with a pasted link"
                    onSubmit={(event) => void finishFromLink(event)}
                  >
                    <label className={styles.field}>
                      Rumik did not open? Paste the link the browser page shows:
                      <TextField
                        placeholder="rumik://auth/callback?…"
                        autoComplete="off"
                        spellCheck={false}
                        value={returnLink}
                        onChange={(event) => setReturnLink(event.target.value)}
                      />
                    </label>
                    <Button
                      type="submit"
                      variant="secondary"
                      disabled={busy || returnLink.trim() === ""}
                    >
                      Finish sign-in
                    </Button>
                  </form>
                ) : null}
              </>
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
