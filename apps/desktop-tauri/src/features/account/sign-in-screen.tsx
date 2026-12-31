import { useState, type ReactNode } from "react";
import type { DeploymentMode } from "@rumik/domain/deployment";
import {
  asksForSecondStep,
  TwoStepCodeCard,
  WorkspaceSignInCard,
  type SignInCredentials,
  type TwoStepCodeClient,
  type WorkspaceSignInIdentity,
} from "@rumik/web-ui";
import { signInErrorMessage } from "@/lib/oauth-errors";
import { openExternalUrl } from "@/lib/open-external-url";
import { useServers } from "@/features/servers/servers-context";
import { GoogleHandoffNotice } from "./google-handoff";
import { InlineSignUpScreen, type InlineSignUpClient } from "./inline-auth-screens";
import styles from "./account.module.css";

export type SignInClient = {
  signIn: {
    email(input: { email: string; password: string }): Promise<{
      data: unknown;
      error: { code?: string; status?: number; message?: string } | null;
    }>;
  };
  signUp?: InlineSignUpClient["signUp"];
  twoFactor: TwoStepCodeClient;
};

type Mode = "signin" | "signup";

/**
 * The desktop sign-in screen: the shared `WorkspaceSignInCard` with the desktop-only browser
 * hand-off, keychain notices, and inline sign-up / password reset when the workspace has no web
 * app to open.
 */
export function SignInScreen({
  authClient,
  webUrl,
  onSignedIn,
  onSecondStep,
  onBeforeSignIn,
  onGoogleSignIn,
  identity,
  deploymentOrigin,
  displayMode,
  host,
  hasWorkspace = false,
  notice,
  onSwitchWorkspace,
  onJoinWorkspace,
  onSelfHostedSignIn,
}: {
  authClient: SignInClient;
  webUrl: string;
  onSignedIn: () => void;
  onSecondStep?: (waiting: boolean) => void;
  onBeforeSignIn?: () => void;
  /**
   * Starts the system-browser Google sign-in. The session arrives later through the
   * `rumik://auth/callback` deep link, so this only opens the browser. Omit it to hide the button.
   */
  onGoogleSignIn?: () => Promise<string | void>;
  identity: WorkspaceSignInIdentity;
  deploymentOrigin: string;
  /** Resolved by the caller with `resolveDisplayMode`. */
  displayMode: DeploymentMode;
  /** Exact normalized host, punycode preserved. */
  host: string;
  hasWorkspace?: boolean;
  notice?: ReactNode;
  onSwitchWorkspace?: () => void;
  onJoinWorkspace?: () => void;
  onSelfHostedSignIn?: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<Mode>("signin");
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [secondStep, setSecondStep] = useState(false);
  const servers = useServers();
  const activeId = servers?.activeServerId ?? null;
  const googleFailure =
    servers?.googleFailure && servers.googleFailure.profileId === activeId
      ? servers.googleFailure
      : null;
  const handoff =
    servers?.googleHandoff && servers.googleHandoff.profileId === activeId
      ? servers.googleHandoff
      : null;

  const google = async (): Promise<void> => {
    if (!onGoogleSignIn) return;
    setBusy(true);
    setError(null);
    setResetNotice(null);
    servers?.clearGoogleFailure();
    try {
      onBeforeSignIn?.();
      await onGoogleSignIn();
    } catch (cause) {
      setError(signInErrorMessage({ message: cause instanceof Error ? cause.message : undefined }));
    } finally {
      setBusy(false);
    }
  };

  const submit = async ({ email, password }: SignInCredentials): Promise<void> => {
    setBusy(true);
    setError(null);
    setResetNotice(null);
    servers?.clearGoogleFailure();
    try {
      onBeforeSignIn?.();
      const result = await authClient.signIn.email({ email, password });
      if (result.error) setError(signInErrorMessage(result.error));
      else if (asksForSecondStep(result.data)) toSecondStep(true);
      else onSignedIn();
    } catch (cause) {
      setError(signInErrorMessage({ message: cause instanceof Error ? cause.message : undefined }));
    } finally {
      setBusy(false);
    }
  };

  const toSecondStep = (waiting: boolean): void => {
    setSecondStep(waiting);
    onSecondStep?.(waiting);
  };

  const createAccount = (): void => {
    if (webUrl !== "") {
      openExternalUrl(`${webUrl}/auth/signup`);
      return;
    }
    setError(null);
    setMode("signup");
  };

  const forgotPassword = (): void => {
    if (webUrl !== "") {
      openExternalUrl(`${webUrl}/auth/forgot-password`);
      return;
    }
    setResetNotice("This workspace can't reset passwords by email. Ask its admin for help.");
  };

  if (mode === "signup") {
    return (
      <InlineSignUpScreen
        authClient={authClient}
        onBeforeSignIn={onBeforeSignIn}
        onBack={() => setMode("signin")}
      />
    );
  }

  if (secondStep) {
    return (
      <TwoStepCodeCard
        client={authClient}
        notice={notice}
        onVerified={() => onSignedIn()}
        onBack={() => toSecondStep(false)}
      />
    );
  }

  const failureText =
    googleFailure === null ? null : `${googleFailure.title}. ${googleFailure.body}`;
  const errorText = error ?? failureText;

  return (
    <WorkspaceSignInCard
      identity={identity}
      deploymentOrigin={deploymentOrigin}
      displayMode={displayMode}
      host={host}
      hasWorkspace={hasWorkspace}
      notice={
        <>
          {notice}
          {resetNotice === null ? null : (
            <p role="status" className={styles.inlineNotice}>
              {resetNotice}
            </p>
          )}
        </>
      }
      googleHandoff={
        handoff === null ? null : (
          <GoogleHandoffNotice
            authUrl={handoff.authUrl}
            busy={busy}
            onFinishFromLink={(raw) => servers?.completeSignInFromLink(raw) ?? Promise.resolve()}
          />
        )
      }
      error={errorText}
      busy={busy}
      onGoogleSignIn={onGoogleSignIn === undefined ? undefined : () => void google()}
      onSignIn={(credentials) => void submit(credentials)}
      onCreateAccount={createAccount}
      onForgotPassword={forgotPassword}
      onJoinWorkspace={onJoinWorkspace}
      onSelfHostedSignIn={onSelfHostedSignIn}
      onSwitchWorkspace={onSwitchWorkspace}
    />
  );
}
