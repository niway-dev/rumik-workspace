import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { RumikMark } from "@rumik/web-ui";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { TextField } from "@/ui/text-field";
import { signInErrorMessage } from "@/lib/oauth-errors";
import { openExternalUrl } from "@/lib/open-external-url";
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
        <RumikMark size={40} variant="full" />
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
        {webUrl === "" ? null : <SignUpLink url={`${webUrl}/auth/signup`} />}
      </Card>
    </div>
  );
}

/**
 * "New here? Create an account": opens the sign-up page in the system browser (the address is
 * copied if the browser cannot open). The small icon copies it for another browser profile, so the
 * raw URL never takes a row of its own.
 */
function SignUpLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <p className={styles.signUp}>
      <span>New here?</span>
      <button type="button" className={styles.linkButton} onClick={() => openExternalUrl(url)}>
        Create an account
      </button>
      <button
        type="button"
        className={styles.iconButton}
        aria-label={copied ? "Copied" : "Copy sign-up link"}
        title="Copy sign-up link"
        onClick={() => void copy()}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {copied ? (
            <path d="M3 8.5l3.2 3.2L13 4.8" />
          ) : (
            <>
              <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
              <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
            </>
          )}
        </svg>
      </button>
    </p>
  );
}
