import * as stylex from "@stylexjs/stylex";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import type { DeploymentIdentity, DeploymentMode } from "@rumik/domain/deployment";

import { AuthScreenFrame, authStyles } from "./auth-screen-frame";
import { WorkspaceIdentityCard } from "./workspace-identity-card";

export type WorkspaceSignInIdentity = Pick<
  DeploymentIdentity,
  "name" | "logoUrl" | "authMethods" | "signup"
>;

export type SignInCredentials = {
  email: string;
  password: string;
};

export type WorkspaceSignInCardProps = {
  identity: WorkspaceSignInIdentity;
  deploymentOrigin: string;
  /** Resolved by the caller with `resolveDisplayMode`. */
  displayMode: DeploymentMode;
  /** Exact normalized host, punycode preserved. */
  host: string;
  /** State B: a workspace is selected and its identity card is shown. */
  hasWorkspace?: boolean;
  notice?: ReactNode;
  googleHandoff?: ReactNode;
  error?: ReactNode;
  busy?: boolean;
  onGoogleSignIn?: () => void;
  onSignIn: (credentials: SignInCredentials) => void;
  onCreateAccount?: () => void;
  onForgotPassword?: () => void;
  onJoinWorkspace?: () => void;
  onSelfHostedSignIn?: () => void;
  onSwitchWorkspace?: () => void;
};

/** WS-SignIn: Cloud-default and selected-workspace sign-in driven by the identity's auth methods. */
export function WorkspaceSignInCard({
  identity,
  deploymentOrigin,
  displayMode,
  host,
  hasWorkspace = false,
  notice,
  googleHandoff,
  error,
  busy = false,
  onGoogleSignIn,
  onSignIn,
  onCreateAccount,
  onForgotPassword,
  onJoinWorkspace,
  onSelfHostedSignIn,
  onSwitchWorkspace,
}: WorkspaceSignInCardProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const headingId = useId();
  const emailId = useId();
  const passwordId = useId();
  const hasGoogle = identity.authMethods.includes("google");
  const hasPassword = identity.authMethods.includes("password");
  const showGoogle = hasGoogle && onGoogleSignIn !== undefined;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onSignIn({ email, password });
  };

  return (
    <AuthScreenFrame>
      <section {...stylex.props(authStyles.card)} aria-labelledby={headingId}>
        {hasWorkspace ? (
          <WorkspaceIdentityCard
            identity={identity}
            deploymentOrigin={deploymentOrigin}
            displayMode={displayMode}
            host={host}
            action={
              onSwitchWorkspace === undefined ? undefined : (
                <button
                  type="button"
                  {...stylex.props(authStyles.ghostBtn)}
                  onClick={() => onSwitchWorkspace()}
                >
                  Switch
                </button>
              )
            }
          />
        ) : null}
        <div {...stylex.props(authStyles.headerStack)}>
          <h2 id={headingId} {...stylex.props(authStyles.heading)}>
            {hasWorkspace ? `Sign in to ${identity.name}` : "Sign in to Rumik"}
          </h2>
          <p {...stylex.props(authStyles.note)}>
            {hasWorkspace ? `Use your ${identity.name} account.` : "Welcome back."}
          </p>
        </div>
        {notice}
        {showGoogle ? (
          <button
            type="button"
            disabled={busy}
            {...stylex.props(authStyles.outlineBtn, authStyles.buttonFull)}
            onClick={() => onGoogleSignIn?.()}
          >
            Continue with Google
          </button>
        ) : null}
        {googleHandoff}
        {showGoogle && hasPassword ? (
          <div {...stylex.props(authStyles.separator)} role="separator">
            <span {...stylex.props(authStyles.separatorRule)} />
            <span>or with email</span>
            <span {...stylex.props(authStyles.separatorRule)} />
          </div>
        ) : null}
        {hasPassword ? (
          <form {...stylex.props(authStyles.form)} onSubmit={submit}>
            <div {...stylex.props(authStyles.field)}>
              <label htmlFor={emailId} {...stylex.props(authStyles.fieldLabel)}>
                Email
              </label>
              <input
                id={emailId}
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                required
                disabled={busy}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                {...stylex.props(authStyles.input)}
              />
            </div>
            <div {...stylex.props(authStyles.field)}>
              <div {...stylex.props(authStyles.fieldLabelRow)}>
                <label htmlFor={passwordId} {...stylex.props(authStyles.fieldLabel)}>
                  Password
                </label>
                {onForgotPassword === undefined ? null : (
                  <button
                    type="button"
                    {...stylex.props(authStyles.quietBtn)}
                    onClick={() => onForgotPassword()}
                  >
                    Forgot?
                  </button>
                )}
              </div>
              <input
                id={passwordId}
                type="password"
                autoComplete="current-password"
                placeholder="Your password"
                required
                disabled={busy}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                {...stylex.props(authStyles.input)}
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              {...stylex.props(authStyles.primaryBtn, authStyles.buttonFull)}
            >
              Sign in
            </button>
          </form>
        ) : null}
        {error === undefined || error === null ? null : (
          <p role="alert" {...stylex.props(authStyles.errorText)}>
            {error}
          </p>
        )}
        {identity.signup === "open" && onCreateAccount !== undefined ? (
          <button
            type="button"
            {...stylex.props(authStyles.quietBtn, authStyles.selfCenter)}
            onClick={() => onCreateAccount()}
          >
            New here? Create an account
          </button>
        ) : null}
      </section>
      <div {...stylex.props(authStyles.footerLines)}>
        {onJoinWorkspace === undefined ? null : (
          <button
            type="button"
            {...stylex.props(authStyles.quietBtn, authStyles.quietCenter)}
            onClick={() => onJoinWorkspace()}
          >
            Got an invite? Join a workspace
          </button>
        )}
        {hasWorkspace || onSelfHostedSignIn === undefined ? null : (
          <button
            type="button"
            {...stylex.props(authStyles.quietBtn, authStyles.quietCenter)}
            onClick={() => onSelfHostedSignIn()}
          >
            Your team hosts its own Rumik? Sign in to a self-hosted workspace
          </button>
        )}
      </div>
    </AuthScreenFrame>
  );
}
